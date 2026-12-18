import { Logger } from '@nestjs/common';
import type { Server } from 'socket.io';
import type { RunsView, RunSummary } from '../contract/api';
import type { ClientToServerEvents, LiveRunUsage, ServerToClientEvents } from '../contract/views/live';
import type { DoneLatelyItem } from '../contract/views/overview/done';
import type { Clock } from '../core/clock';
import { PhaseTimes, SLOW_MS } from '../core/output/phase-times';
import type { BacklogChange, LiveChange } from '../live/change';
import type { LiveWatches } from '../live/watch-registry';
import type { BacklogLive } from './backlogs/backlog-live';
import { DoneLatelyChanges } from './done-lately/changes';
import type { DoneLatelyService } from './done-lately/done-lately.service';
import { type LiveFlowRooms, room } from './live-flow-rooms';
import type { LivePush } from './overview/live-push';
import type { StatsPush } from './stats/push';
import { RunListChanges } from './run-queries/run-list/changes';
import type { RunListRows } from './run-queries/run-list/rows';
import type { RunUsageReader } from './run-usage';

/** What one batch window heard: the run changes and the backlog changes. */
interface LiveBatch {
  changes: LiveChange[];
  backlogChanges: BacklogChange[];
}

/** Works out and sends what one batch of changes changed, to every socket and the rooms that watch it. */
export class LivePublisher {
  private readonly logger = new Logger(LivePublisher.name);
  private readonly changes = new RunListChanges();
  private readonly doneChanges = new DoneLatelyChanges();

  constructor(
    private readonly rows: RunListRows,
    private readonly clock: Clock,
    private readonly usage: RunUsageReader,
    private readonly doneLately: DoneLatelyService,
    private readonly overviewPush: LivePush,
    private readonly statsPush: StatsPush,
    private readonly flows: LiveFlowRooms,
    private readonly backlogLive: BacklogLive,
    private readonly watches: LiveWatches,
    private readonly server: () => Server<ClientToServerEvents, ServerToClientEvents>,
  ) {}

  /** The first connect sets what later run changes are compared with. */
  setBaseline(view: RunsView): void {
    if (!this.changes.hasBaseline()) {
      this.changes.reset(view);
    }
  }

  /** The first connect sets what later Done lately changes are compared with: the items and the accepted milestones. */
  setDoneBaseline(items: DoneLatelyItem[], accepted: string[]): void {
    if (!this.doneChanges.hasBaseline()) {
      this.doneChanges.reset(items, accepted);
    }
  }

  /**
   * Sends the changed rows to every socket and the flow of each run, and of its parent, to the room that watches it,
   * then one `usage` event per spent key. Each consumer gets its share of the batch. A spent key builds no flow and
   * moves no finished item, so a batch of spent keys alone reads no rows. Once a connect set the Done lately baseline, a batch that touches a run listed done
   * before or after it, or a milestone that became or stopped being accepted, works the items out once from the rows
   * read and sends the parts that changed; other changes read nothing for Done lately. Nothing without a socket.
   */
  async publish(batch: LiveBatch, spent: string[]): Promise<void> {
    const { changes, backlogChanges } = batch;
    const keys = [...new Set(changes.map((change) => change.key))];
    if (this.server().sockets.sockets.size === 0) {
      return;
    }
    const phases = new PhaseTimes(this.clock);
    let read: string[] = [];
    let doneTouched = false;
    try {
      await this.watches.onBatch(changes, backlogChanges);
      if (keys.length > 0) {
        const update = await this.rows.update(changes, phases);
        read = update.read;
        doneTouched = await this.publishChanged(changes, update, phases);
      }
      if (changes.length > 0 || backlogChanges.length > 0) {
        await phases.time('backlogs', () => this.publishBacklogs(batch));
      }
      await phases.time('send', () => this.sendUsage(spent));
      if (changes.length > 0 || backlogChanges.length > 0) {
        void this.statsPush.refresh(changes, backlogChanges);
      }
      if (this.doneChanges.hasBaseline() && this.changes.hasBaseline()) {
        const accepted = await this.doneChanges.acceptanceMoved(backlogChanges, (backlog, numbers) =>
          this.doneLately.acceptedAmong(backlog, numbers),
        );
        if (doneTouched || accepted) {
          await phases.time('done lately', () => this.publishDone(this.changes.view(), phases));
        }
        if (keys.length > 0 || backlogChanges.length > 0) {
          await phases.time('overview', () => this.overviewPush.refresh(this.changes.view(), changes, backlogChanges));
        }
      }
      if (phases.took() > SLOW_MS) {
        const named = [...new Set([...keys, ...spent])].join(', ');
        const ran = read.length > 0 ? `read runs ${read.join(', ')}` : 'read no runs';
        this.logger.warn(`live update of ${named} took ${phases.took()} ms: ${phases.line()}; ${ran}`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'live update failed';
      this.logger.error(message);
    }
  }

  /** One `backlog` event per backlog the batch wrote to or whose task runs it changed, with only the changed items. */
  private async publishBacklogs(batch: LiveBatch): Promise<void> {
    for (const part of await this.backlogLive.parts(batch)) {
      this.server().emit('backlog', part);
    }
  }

  /** One `usage` event per spent key. */
  private async sendUsage(spent: string[]): Promise<void> {
    const sent = new Map<string, LiveRunUsage>();
    for (const key of spent) {
      for (const entry of await this.usage.entries(key)) {
        sent.set(entry.key, entry);
      }
    }
    for (const entry of sent.values()) {
      this.server().emit('usage', entry);
    }
  }

  /** The `run` event for the changed rows and the flows of the watched rooms. True when the batch touches a run listed done. */
  private async publishChanged(
    changes: LiveChange[],
    update: { rows: RunSummary[]; removed: string[] },
    phases: PhaseTimes,
  ): Promise<boolean> {
    const touchesDone = this.changes.touchesDone(update.rows, update.removed);
    const change = await phases.time('diff', () => Promise.resolve(this.changes.apply(update.rows, update.removed)));
    await phases.time('send', async () => {
      if (change && (change.rows.length > 0 || change.removed.length > 0)) {
        this.server().emit('run', change);
      }
      this.flows.prune();
      const keys = [...new Set(changes.map((change) => change.key))];
      for (const key of keys) {
        if (this.watched(key)) {
          await this.flows.publish(key, ofKey(changes, key));
        }
      }
      // A subtask's step, cost and time show on its parent's page as its task section and figures.
      for (const [parent, subtasks] of this.parentsToRefresh(keys, changes, update.rows)) {
        if (this.flows.has(parent)) {
          await this.refreshTasks(parent, subtasks, update.rows);
        } else {
          await this.flows.publish(parent, subtasks);
        }
      }
    });
    return touchesDone;
  }

  /** The `done` event to every socket: the parts that differ from the items last sent, and nothing when none does. */
  private async publishDone(view: RunsView, phases: PhaseTimes): Promise<void> {
    const part = this.doneChanges.since(await this.doneLately.fromView(view, phases));
    if (part) {
      this.server().emit('done', part);
    }
  }

  private watched(key: string): boolean {
    return this.server().sockets.adapter.rooms.has(room(key));
  }

  /** The watched parents of the changed keys, each once, with the changes of its subtasks; a parent that changed itself too has its own changes published before. */
  private parentsToRefresh(
    keys: string[],
    changes: LiveChange[],
    runs: Array<{ key: string; parentKey?: string }>,
  ): Map<string, LiveChange[]> {
    const parents = new Map<string, LiveChange[]>();
    for (const key of keys) {
      const parentKey = runs.find((row) => row.key === key)?.parentKey;
      if (parentKey && this.watched(parentKey)) {
        parents.set(parentKey, [...(parents.get(parentKey) ?? []), ...ofKey(changes, key)]);
      }
    }
    return parents;
  }

  private async refreshTasks(parent: string, subtasks: LiveChange[], rows: RunSummary[]): Promise<void> {
    const entry = (await this.usage.entries(parent)).find((item) => item.key === parent);
    if (entry) {
      const { tokens, usd, cpuPeak, memPeak } = entry;
      await this.flows.publishTasks(parent, { tokens, usd, cpuPeak, memPeak }, subtasks, rows);
    }
  }
}

/** The changes of one run. */
function ofKey(changes: LiveChange[], key: string): LiveChange[] {
  return changes.filter((change) => change.key === key);
}
