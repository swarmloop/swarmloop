import { randomUUID } from 'crypto';
import { HttpException, Injectable, Logger, Optional } from '@nestjs/common';
import type { OnModuleDestroy } from '@nestjs/common';
import { Clock } from '../../../core/clock';
import { backgroundWork } from '../../../core/runtime/background-work';
import { inOperation } from '../../../core/runtime/operation';
import type { StartBy } from '../../../core/errors/pipeline-result';
import { SwarmloopError } from '../../../core/errors/swarmloop-error';
import { BacklogChatRepository } from '../../../history/backlog/chat.repository';
import type { BacklogRecord, BacklogTurnRecord } from '../../../history/backlog/writers';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { chatNamed } from '../../../contract/backlog/chat-names';
import { emptyChange } from '../../../live/change';
import { LiveHub } from '../../../live/live.hub';
import { BacklogQueries } from '../queries';
import { AppConfig } from '../../../config/env/env';
import { RunStop } from '../../../agent/run/stop';
import { SandboxService } from '../../../sandbox/sandbox.service';
import { BacklogScheduler } from '../scheduling/scheduler';
import { PlannerTurnActions } from './actions';
import { messageView, turnView } from './views';
import { BacklogTurnRunner, TURN_STEP } from './turns/turn-runner';
import { TurnTakes } from './turns/turn-takes';
import { BacklogDeletes } from '../actions/backlog-deletes';
import { failedKeys, holdsBacklog, resumeTarget, waitsForTry } from './turns/turn-hold';
import { waitOf } from './turns/turn-wait';
import type { TurnOutcome } from './turns/turn-wait';

/** The backlog has no failed turn for Resume to run again. */
export class NoFailedTurn extends SwarmloopError {}

/** What a person reads when a turn fails for a reason that is not theirs to fix. */
const UNEXPECTED = 'The planner could not finish this turn. The reason is in the server log.';

/** The longest a timer waits in one go; a usage limit is never longer than a week. */
const MAX_DELAY_MS = 2 ** 31 - 1;

/**
 * The planner of every backlog. It wakes on a person's message and on the end of the scheduler's events pass, runs one
 * turn per backlog at a time (what comes while a turn runs goes into that turn, and a wake starts one next turn only
 * for what the running turn did not take), and owns its running turns and timers: it waits for them when the module closes.
 */
@Injectable()
export class BacklogPlanner implements OnModuleDestroy {
  private readonly logger = new Logger(BacklogPlanner.name);
  /** The work of each backlog that has a turn running. */
  private readonly running = new Map<number, Promise<void>>();
  /** The work the planner starts: each backlog's turns, and the timers' work. */
  private readonly work = backgroundWork.owner('BacklogPlanner');
  /** The backlogs that were woken while a turn ran or waited. */
  private readonly woken = new Set<number>();
  /** The timers of the turns that wait for a usage limit or a code host outage to end. */
  private readonly timers = new Map<number, NodeJS.Timeout>();
  /** The turn of each backlog whose timer fired while other work of the backlog ran; its loop runs it next. */
  private readonly due = new Map<number, { backlog: BacklogRecord; turnKey: string }>();
  /** The turn of each backlog whose agent is launched now: a halt stops it. */
  private readonly launching = new Map<number, string>();
  /** The backlogs being deleted: no turn starts for them again, so nothing is armed or woken for them. */
  private readonly halted = new Set<number>();
  private unsubscribe: (() => void) | null = null;
  private closed = false;

  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly queries: BacklogQueries,
    private readonly chat: BacklogChatRepository,
    private readonly runner: BacklogTurnRunner,
    private readonly actions: PlannerTurnActions,
    private readonly scheduler: BacklogScheduler,
    private readonly clock: Clock,
    private readonly takes: TurnTakes,
    private readonly runStop: RunStop,
    private readonly sandbox: SandboxService,
    private readonly config: AppConfig,
    deletes: BacklogDeletes,
    @Optional() private readonly live?: LiveHub,
  ) {
    deletes.onHalt((backlogId) => this.halt(backlogId));
  }

  /** Starts the planner of the API server: it subscribes to the events pass and recovers the turns a stop left. */
  async start(): Promise<void> {
    this.unsubscribe = this.scheduler.afterEvents(() => this.wakeWaiting());
    await this.recover();
  }

  /** Stops the timers and the subscription, and waits for the turns that run. */
  async onModuleDestroy(): Promise<void> {
    this.closed = true;
    this.unsubscribe?.();
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.due.clear();
    await this.work.settled();
  }

  /**
   * Stops the planner of a backlog that is being deleted: no turn starts for it again, its timer and its wake go, and
   * the turn under way is stopped, so it applies nothing. The work it started ends before this resolves.
   */
  async halt(backlogId: number): Promise<void> {
    this.halted.add(backlogId);
    this.woken.delete(backlogId);
    this.due.delete(backlogId);
    clearTimeout(this.timers.get(backlogId));
    this.timers.delete(backlogId);
    const turnKey = this.launching.get(backlogId);
    if (turnKey !== undefined) {
      this.runStop.halt(turnKey);
      await this.sandbox.stopRun(turnKey, TURN_STEP, this.config.env.STOP_GRACE_S);
    }
    await this.running.get(backlogId)?.catch(() => undefined);
  }

  /** A person's message: a turn takes what waits. A running turn takes it into itself; while one waits for a limit or a code host, one next turn follows it. */
  wake(backlogId: number): void {
    if (this.closed || this.halted.has(backlogId)) return;
    // A running turn takes what came into itself; only what it does not take starts one next turn.
    if (!this.takes.take(backlogId)) this.woken.add(backlogId);
    if (!this.running.has(backlogId) && !this.timers.has(backlogId)) this.begin(backlogId, () => Promise.resolve());
  }

  /** Runs the backlog's last turn again under its key, with the items it took, when it failed; or an applied turn whose sending failed. */
  async resume(backlogName: string): Promise<void> {
    const backlog = await this.find(backlogName);
    const id = backlog.id as number;
    const failed = resumeTarget(await this.chat.turnsOf(id));
    if (!failed) throw new NoFailedTurn(`${backlogName} has no failed turn to resume`);
    if (this.running.has(id)) throw new SwarmloopError(`${backlogName}: the planner is working on a turn`);
    this.begin(id, () => this.execute(backlog, failed.turnKey, 'person'));
  }

  /** On the end of each events pass: wakes a backlog whose last turn does not hold it, only for messages and events no turn has taken, so a failed turn is never started again by itself. */
  private async wakeWaiting(): Promise<void> {
    try {
      for (const id of await this.chat.backlogsWithWaitingWork()) {
        if (!holdsBacklog(await this.chat.turnsOf(id))) this.wake(id);
      }
    } catch (error) {
      this.logger.warn(`planner pass failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** After a start: sends again what an applied turn recorded, runs a running turn again under its key, and sets the timer of a turn that waits for its next try. */
  private async recover(): Promise<void> {
    const backlogs = await this.backlogs.listBacklogs();
    for (const turn of await this.chat.turnsByStatus(['applied', 'running', 'waiting'])) {
      const backlog = backlogs.find((candidate) => candidate.id === turn.backlogId);
      if (!backlog) continue;
      if (waitsForTry(turn)) this.arm(backlog, turn.turnKey, turn.nextTryAt);
      else this.begin(turn.backlogId, () => this.runAgain(backlog, turn));
    }
  }

  /** A running turn's rows a dead process left open are ended, with their cost kept, before the turn launches again. */
  private async runAgain(backlog: BacklogRecord, turn: BacklogTurnRecord): Promise<void> {
    if (turn.status === 'running') await this.runner.closeLeftOpen(turn.turnKey);
    await this.execute(backlog, turn.turnKey, 'machine');
  }

  /** Starts the work of a backlog, then the turns that were asked for meanwhile, one after the other. */
  private begin(backlogId: number, first: () => Promise<void>): void {
    // Its own operation: what the planner sends is judged apart from the pass or request that woke it.
    const work = inOperation({ kind: 'planner turn', name: 'planner turn' }, async () => {
      try {
        await this.guarded(first);
        await this.runDue(backlogId);
        while (!this.closed && !this.timers.has(backlogId) && this.woken.delete(backlogId)) {
          await this.guarded(() => this.newTurn(backlogId));
          await this.runDue(backlogId);
        }
      } finally {
        this.running.delete(backlogId);
      }
    });
    this.running.set(backlogId, this.work.track(work));
  }

  /** Runs the turn whose next try came during the work just done, once, while it still waits for it. */
  private async runDue(backlogId: number): Promise<void> {
    const entry = this.due.get(backlogId);
    this.due.delete(backlogId);
    if (entry && !this.closed) await this.guarded(() => this.executeWaiting(entry.backlog, entry.turnKey));
  }

  private async guarded(work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.logger.warn(`planner turn failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** A turn that takes every waiting message and event, and those of the backlog's failed turns. Nothing waiting launches nothing. */
  private async newTurn(backlogId: number): Promise<void> {
    const failed = failedKeys(await this.chat.turnsOf(backlogId));
    const waiting = await this.chat.waitingItems(backlogId, failed);
    if (waiting.messages.length + waiting.events.length === 0) return;
    const backlog = (await this.backlogs.listBacklogs()).find((candidate) => candidate.id === backlogId);
    if (!backlog) return;
    const turnKey = `turn-${backlogId}-${randomUUID()}`;
    const active = (await this.backlogs.milestones(backlogId)).find((milestone) => milestone.status === 'active');
    await this.chat.saveTurn({
      backlogId,
      turnKey,
      status: 'running',
      reason: '',
      nextTryAt: null,
      createdAt: this.clock.iso(),
      milestoneId: active?.id ?? null,
    });
    await this.chat.takeInto(backlogId, turnKey, failed);
    await this.execute(backlog, turnKey, 'machine');
  }

  /**
   * Runs a turn that exists: an applied one is only sent again; any other launches, started by a person (Resume) or by
   * the machine. Its end is written and shown; a usage limit or a code host outage ends in a wait.
   */
  private async execute(backlog: BacklogRecord, turnKey: string, by: StartBy): Promise<void> {
    const turn = (await this.chat.findTurn(turnKey)) as BacklogTurnRecord;
    try {
      if (turn.status === 'applied') {
        // A next try that has come is spent: a new wait sets it again, a failure must not show it.
        await this.mark(turn, { reason: '', nextTryAt: null });
        const outcome = await this.resend(backlog, turnKey);
        if (outcome.status === 'waiting') await this.waitFor(backlog, turnKey, outcome);
      } else {
        await this.mark(turn, { status: 'running', reason: '', nextTryAt: null });
        await this.publishTurn(backlog, turnKey);
        const items = await this.chat.itemsOfTurn(turnKey);
        if (items.messages.length + items.events.length === 0) {
          await this.mark(turn, { status: 'done' });
        } else {
          await this.runTaking(backlog, turnKey, by);
        }
      }
    } catch (error) {
      await this.fail(backlog, turnKey, error);
    }
    await this.publish(backlog, turnKey);
  }

  /** Runs the turn with its take window open: what comes meanwhile is taken into it. The window closes before the turn waits, fails or ends. */
  private async runTaking(backlog: BacklogRecord, turnKey: string, by: StartBy): Promise<void> {
    this.takes.open(backlog.id as number, turnKey, () => this.publishTurn(backlog, turnKey));
    this.launching.set(backlog.id as number, turnKey);
    try {
      const outcome = await this.runner.run(backlog.name, turnKey, by);
      await this.takes.close(turnKey);
      if (outcome.status === 'waiting') await this.waitFor(backlog, turnKey, outcome);
    } finally {
      this.launching.delete(backlog.id as number);
      await this.takes.close(turnKey);
    }
  }

  /** The timer's work: the turn runs only when it still waits for its next try, never after it was sent or done meanwhile. */
  private async executeWaiting(backlog: BacklogRecord, turnKey: string): Promise<void> {
    const turn = await this.chat.findTurn(turnKey);
    if (turn && waitsForTry(turn)) await this.execute(backlog, turnKey, 'machine');
  }

  /** Sends again what an applied turn recorded. A code host outage is a wait; any other error is thrown. */
  private async resend(backlog: BacklogRecord, turnKey: string): Promise<TurnOutcome> {
    try {
      await this.actions.apply(backlog.name, turnKey, { say: '', actions: [] });
      return { status: 'done' };
    } catch (error) {
      const wait = waitOf(error);
      if (wait) return wait;
      throw error;
    }
  }

  /** The one waiting path of a usage limit and a code host outage: the turn shows its next try and runs again then. An applied turn keeps 'applied'. */
  private async waitFor(
    backlog: BacklogRecord,
    turnKey: string,
    outcome: Extract<TurnOutcome, { status: 'waiting' }>,
  ): Promise<void> {
    const turn = (await this.chat.findTurn(turnKey)) as BacklogTurnRecord;
    await this.mark(turn, {
      status: turn.status === 'applied' ? 'applied' : 'waiting',
      reason: outcome.reason,
      nextTryAt: outcome.resumesAt,
    });
    this.arm(backlog, turnKey, outcome.resumesAt);
  }

  /** A failed turn keeps its items waiting and says why in the chat. An applied turn keeps its status: its actions are written and are never made twice. */
  private async fail(backlog: BacklogRecord, turnKey: string, error: unknown): Promise<void> {
    this.logger.warn(`turn ${turnKey} failed: ${error instanceof Error ? error.message : String(error)}`);
    const reason = error instanceof SwarmloopError || error instanceof HttpException ? error.message : UNEXPECTED;
    const turn = (await this.chat.findTurn(turnKey)) as BacklogTurnRecord;
    await this.mark(turn, { status: turn.status === 'applied' ? 'applied' : 'failed', reason });
    await this.backlogs.addMessage({
      backlogId: backlog.id as number,
      messageKey: `${turnKey}-failed-${this.clock.now().toString(36)}`,
      author: 'planner',
      kind: 'failed',
      text: `This turn failed: ${reason}\n\nResume runs it again with the same messages and events.`,
      proposes: null,
      turn: turnKey,
      attachments: [],
      offers: [],
      createdAt: this.clock.iso(),
    });
  }

  /** Runs a turn again at its next try, through the clock, only while that turn still waits for it. */
  private arm(backlog: BacklogRecord, turnKey: string, nextTryAt: string | null): void {
    if (this.closed) return;
    const id = backlog.id as number;
    if (this.halted.has(id)) return;
    clearTimeout(this.timers.get(id));
    const wait = Math.min(MAX_DELAY_MS, Math.max(0, Date.parse(nextTryAt ?? '') - this.clock.now() || 0));
    const timer = setTimeout(() => {
      this.timers.delete(id);
      if (this.closed) return;
      // Other work of the backlog runs: its loop runs this turn right after that work.
      if (this.running.has(id)) this.due.set(id, { backlog, turnKey });
      else this.begin(id, () => this.executeWaiting(backlog, turnKey));
    }, wait);
    timer.unref();
    this.timers.set(id, timer);
  }

  private async mark(turn: BacklogTurnRecord, change: Partial<BacklogTurnRecord>): Promise<void> {
    const current = (await this.chat.findTurn(turn.turnKey)) ?? turn;
    await this.chat.saveTurn({ ...current, ...change });
  }

  /** Sends the planner's lines of the turn and then its status to the dashboard. */
  private async publish(backlog: BacklogRecord, turnKey: string): Promise<void> {
    const recent = await this.chat.lastMessages(backlog.id as number, 20);
    for (const message of recent.messages.filter((item) => item.turn === turnKey && item.author === 'planner')) {
      const view = messageView(message);
      // The chat may not hold the tasks the message offers or proposes: it carries their names, as the chat's own read does.
      const names = await this.queries.chatNames(backlog.id as number, chatNamed([], [view]));
      this.live?.backlog({ backlog: backlog.name, message: view, names });
    }
    await this.publishTurn(backlog, turnKey);
  }

  /** Sends the turn's status to the dashboard. */
  private async publishTurn(backlog: BacklogRecord, turnKey: string): Promise<void> {
    const turn = await this.chat.findTurn(turnKey);
    if (!turn) return;
    this.live?.backlog({ backlog: backlog.name, turn: turnView(turn) });
    await this.publishCost(backlog, turn);
  }

  /** A turn's cost is part of its milestone's cost and of the backlog's summary: the milestone goes out as changed. */
  private async publishCost(backlog: BacklogRecord, turn: BacklogTurnRecord): Promise<void> {
    if (!this.live || !turn.usd || turn.milestoneId === null || turn.milestoneId === undefined) return;
    const milestone = (await this.backlogs.milestones(backlog.id as number)).find(
      (item) => item.id === turn.milestoneId,
    );
    if (milestone) this.live.backlogChanged({ ...emptyChange(backlog.name), milestones: [milestone.number] });
  }

  private async find(name: string): Promise<BacklogRecord> {
    const backlog = await this.backlogs.findBacklog(name);
    if (backlog === null) throw new SwarmloopError(`no backlog ${name}`);
    return backlog;
  }
}
