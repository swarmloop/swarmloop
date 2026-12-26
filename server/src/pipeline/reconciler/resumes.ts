import { Logger } from '@nestjs/common';
import { Not, IsNull, type FindOptionsWhere } from 'typeorm';
import type { ConnectionsService } from '../../auth/connections/connections.service';
import type { PersonalCredentials } from '../../auth/tokens/personal-credentials.service';
import type { AppConfig } from '../../config/env/env';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { REASON } from '../../contract/states/run-state';
import { waitOf } from '../../contract/states/waits';
import { isListedDone } from '../../contract/views/run-list';
import type { Clock } from '../../core/clock';
import { SERVER_INSTANCE } from '../../core/runtime/server-instance';
import type { RunEntity } from '../../history/entities';
import { readPlanChat, type PlanChatLog, type PlanChatWait } from '../../contract/backlog/plan-chat';
import { pendingMessages, pendingQuestionsOf, type PlanChatStore } from '../../history/backlog/plan-chat.store';
import type { RunRepository } from '../../history/runs/run.repository';
import { storedState, writeRunState } from '../../history/run-state';
import type { CredentialCooldownEntity } from '../../history/waits/credential-cooldown.entity';
import { earliestOf, type RuntimeCooldownRepository } from '../../history/waits/runtime-cooldown.repository';
import type { VisitRepository } from '../../history/visits/visit.repository';
import { isRendererWait, rendererWords } from '../../contract/reasons/renderer-words';
import type { SandboxService } from '../../sandbox/sandbox.service';
import type { CooldownKey } from '../../history/waits/runtime-cooldown.repository';
import { dockerWait } from '../../steps/step-error-end';
import { reasonText } from '../../steps/contract/route';
import type { DiskGuard } from '../housekeeping/disk-guard';
import { RENDERER_WAIT_LIMIT_MS, rendererGaveUp, type RendererProbe } from './renderer-wait';
import type { StallWatch } from './stall-watch';
import type { StartGate } from '../commands/start-gate';
import type { SubtaskPort } from '../subtasks/port';
import { openChainQuestion } from '../planner/chain';
import { pendingStopsOf } from '../planner/stops/held-turn';
import { lastAttemptOf, outageKey, spendKey } from './resume-outages';
import { cooldownKeysOfRuns, healthyStartersOf, readOrLog } from './resume-reads';

/**
 * The runs `resumeWaits` acts on: the waiting runs, which wake by their wait, and every run that is neither running nor
 * done, which can take a person's message after a model-host wait. A run with no state waits.
 */
const WAKE_OR_MESSAGE: FindOptionsWhere<RunEntity>[] = [
  { status: 'waiting' },
  { status: Not('running'), state: IsNull() },
  { status: Not('running'), state: Not('done') },
];

/** What one wake pass reads before its loop, once for every listed run. */
interface WaitFacts {
  /** The plan chats by run key: of the runs that can take a message, and of the runs that wait for a question. */
  chats: ReadonlyMap<string, PlanChatLog>;
  /** The attempt of each waiting run's last visit, by run id. */
  attempts: ReadonlyMap<number, string>;
  /** Every cooldown row, when a listed run waits on one. */
  cooldowns: readonly CredentialCooldownEntity[];
  /** The cooldown keys of each run that waits on a cooldown, by run key. */
  cooldownKeys: ReadonlyMap<string, readonly CooldownKey[]>;
  /** The starters of the runs that wait for a reconnect whose connections all work. */
  healthy: ReadonlySet<string>;
}

function stillWaitingOnDocker(run: RunEntity): boolean {
  return run.status === 'waiting' && storedState(run).reason?.code === ERROR_CODES.DOCKER_UNAVAILABLE;
}

/** The passes of the reconciler that resume a run by themselves. Each resume goes through the start gate as the machine's. */
export class ReconcilerResumes {
  private readonly logger = new Logger(ReconcilerResumes.name);

  constructor(
    private readonly runs: RunRepository,
    private readonly sandbox: SandboxService,
    private readonly config: AppConfig,
    private readonly clock: Clock,
    private readonly gate: StartGate,
    private readonly cooldowns: RuntimeCooldownRepository,
    private readonly subtasks: SubtaskPort,
    private readonly disk: DiskGuard,
    private readonly visits: VisitRepository,
    private readonly stalls: StallWatch,
    /** Which runs a step of this process holds. */
    private readonly claimed: () => (key: string) => boolean,
    /** Settles a run that is `running` as if its process had just died. */
    private readonly reconcile: (run: RunEntity) => Promise<void>,
    private readonly connections?: ConnectionsService,
    private readonly credentials?: PersonalCredentials,
    private readonly planChat?: PlanChatStore,
    /** Takes a run's pending messages in the planner's turn, under the key of the outage it answers. */
    private readonly takeMessages?: (key: string, outage: string) => Promise<void>,
    /** Starts the planner's turn on a run's own stop, which a model host outage left waiting for its next try. */
    private readonly takeStop?: (key: string) => void,
    /** The renderer, which a docker wait that began at its outage also waits for. */
    private readonly renderer?: RendererProbe,
  ) {}

  /**
   * The one wake pass: every waiting run whose wait has ended goes on by itself, once. The end its code has in the table
   * of waits says how: the cooldowns, the retry time, docker, free disk, the starter's connection, the spend under
   * MAX_RUN_USD, the planner's question or an open question. The ends place, children, merge, main and person have
   * other owners (the start gate, the subtask wakes, the merge watch, MainWaitWake and a person), and so do the
   * queued, stalled, returned and ready-to-merge rows: this pass does not wake them. A stopped run's message waiting for
   * the model host is taken in the same pass, from the chats of the listed runs read once before the loop.
   */
  async resumeWaits(): Promise<void> {
    const listed = await this.runs.listRuns(WAKE_OR_MESSAGE);
    const facts = await this.factsOf(listed);
    for (const run of listed) {
      const wait = run.status === 'waiting' ? waitOf(storedState(run).reason?.code) : null;
      switch (wait?.end) {
        case 'cooldown':
          await this.resumeOnCooldown(run, facts);
          break;
        case 'time':
          await this.resumeOnTime(run, facts);
          break;
        case 'docker':
          await this.resumeOnDocker(run, facts);
          break;
        case 'disk':
          await this.resumeOnDisk(run, facts);
          break;
        case 'connection':
          await this.resumeOnConnection(run, facts);
          break;
        case 'spend':
          await this.resumeOnSpend(run, facts);
          break;
        case 'planner':
          await this.resumeOnPlanner(run, facts);
          break;
        case 'input':
          await this.resumeOnInput(run, facts);
          break;
        case 'place':
        case 'children':
        case 'merge':
        case 'main':
        case 'backlog':
        case 'person':
        case undefined:
          // Another owner wakes these, or none does.
          break;
      }
      await this.takeMessageAfterHostWait(run, facts.chats);
    }
  }

  /**
   * What the pass looks at, each kind read once for the listed runs: the visits of the runs whose wait names an outage
   * by its attempt, the cooldowns when a run waits on one, and the plan chats of the runs that can take a message or
   * wait for a question.
   */
  private async factsOf(listed: readonly RunEntity[]): Promise<WaitFacts> {
    const waitingOn = (ends: readonly string[]): RunEntity[] =>
      listed.filter((run) => {
        const end = run.status === 'waiting' ? waitOf(storedState(run).reason?.code)?.end : undefined;
        return end !== undefined && ends.includes(end);
      });
    const named = waitingOn(['time', 'docker', 'disk', 'spend']);
    const stats = named.length > 0 ? await this.visits.statsOfRuns(named.map((run) => run.id)) : new Map();
    const cooling = waitingOn(['cooldown']);
    const cooldowns = cooling.length > 0 ? await this.cooldowns.list() : [];
    const connecting = waitingOn(['connection']);
    const chats = await this.chatsOf(listed, waitingOn(['planner', 'input']));
    const cooldownKeys = await readOrLog(
      this.logger,
      'cooldown keys',
      () => cooldownKeysOfRuns(cooling, { config: this.config, runs: this.runs, credentials: this.credentials }),
      new Map(),
    );
    const healthy = await readOrLog(
      this.logger,
      'connections',
      () => healthyStartersOf(connecting, this.connections),
      new Set<string>(),
    );
    return { chats, attempts: lastAttemptOf(stats), cooldowns, cooldownKeys, healthy };
  }

  /** A usage limit ends at the earliest end of the cooldowns of the run's runtimes, a minute after a reset the provider named. */
  private async resumeOnCooldown(run: RunEntity, facts: WaitFacts): Promise<void> {
    try {
      const keys = facts.cooldownKeys.get(run.key);
      if (!keys || this.clock.now() < earliestOf(facts.cooldowns, keys).resumeAt) return;
      await this.gate.resume(run, { by: 'machine', event: `limit-${run.revision}` });
    } catch (error) {
      this.logger.warn(`resume of ${run.key} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** A host's outage and a CI that did not start end at the next try the reason names. */
  private async resumeOnTime(run: RunEntity, facts: WaitFacts): Promise<void> {
    try {
      const retryAt = Date.parse(storedState(run).reason?.retryAt ?? '');
      if (Number.isFinite(retryAt) && this.clock.now() < retryAt) return;
      const prefix = storedState(run).reason?.code === ERROR_CODES.HOST_UNAVAILABLE ? 'host' : 'ci';
      await this.resumeOnce(run, outageKey(prefix, run, facts.attempts), () => Promise.resolve(true));
    } catch (error) {
      this.logger.warn(`resume of ${run.key} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * A run that waits for docker is probed on every tick and starts nothing while docker is silent, or while the
   * renderer it waited for is. A run with its attempt goes back to settling once docker answers; a run with none gets
   * a resume.
   */
  private async resumeOnDocker(seen: RunEntity, facts: WaitFacts): Promise<void> {
    try {
      if (seen.activeAttempt === null) {
        const answers = await this.sandbox.dockerAnswers();
        const down =
          answers && isRendererWait(storedState(seen).reason?.message ?? '') ? await this.renderer?.stillDown() : null;
        if (!answers) await this.refreshDockerWait(seen.key);
        else if (down) await this.holdOnRenderer(seen.key, down);
        else await this.resumeOnce(seen, outageKey('docker', seen, facts.attempts), () => Promise.resolve(true));
        return;
      }
      const running = await this.sandbox.attemptRunning(seen.activeAttempt);
      if (running === null) await this.refreshDockerWait(seen.key);
      else await this.settleAnswered(seen.key);
    } catch (error) {
      this.logger.warn(`docker wait of ${seen.key} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** A run blocked for lack of disk goes on when the free space is above `MIN_FREE_GB`. Nothing is cleaned. */
  private async resumeOnDisk(run: RunEntity, facts: WaitFacts): Promise<void> {
    try {
      await this.resumeOnce(run, outageKey('disk', run, facts.attempts), () => this.disk.hasFreeSpace());
    } catch (error) {
      this.logger.warn(`resume of ${run.key} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** A run that waits for a person to reconnect goes on when their connection is ok again. */
  private async resumeOnConnection(run: RunEntity, facts: WaitFacts): Promise<void> {
    try {
      if (!run.startedBy || !facts.healthy.has(run.startedBy)) return;
      await this.gate.resume(run, { by: 'machine', event: `git-auth-${run.revision}` });
    } catch (error) {
      this.logger.warn(`resume of ${run.key} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Whether the run can take a message or stop after a model host wait: it is not running, not done and no step of this process holds it. */
  private canTakeMessage(run: RunEntity): boolean {
    const { state, reason } = storedState(run);
    return run.status !== 'running' && !isListedDone(state, reason) && !this.claimed()(run.key);
  }

  /**
   * The plan chats of the runs that can take a message after a model host wait, when messages are taken, and of the
   * runs that wait for a question, by run key, in one read. A failed read is logged and gives no chats, so the wakes of
   * the pass still run.
   */
  private async chatsOf(listed: readonly RunEntity[], asking: readonly RunEntity[]): Promise<Map<string, PlanChatLog>> {
    if (!this.planChat) return new Map();
    const takers = this.takeMessages ? listed.filter((run) => this.canTakeMessage(run)) : [];
    try {
      return await this.planChat.readMany([...new Set([...takers, ...asking])]);
    } catch (error) {
      this.logger.warn(`message turns of this pass failed: ${error instanceof Error ? error.message : String(error)}`);
      return new Map();
    }
  }

  /**
   * A run no step of this process holds, and that is not running, takes its pending message again once the next try
   * of the model host wait the message carries has come, and takes its pending stop the same way. The key names the
   * message and that try, so one outage is taken once. Both come from the chat the pass read once; a run the pass did
   * not read, because a step held it then, has the empty chat and is looked at in the next pass.
   */
  private async takeMessageAfterHostWait(run: RunEntity, chats: ReadonlyMap<string, PlanChatLog>): Promise<void> {
    if (!this.planChat || !this.takeMessages || !this.canTakeMessage(run)) return;
    try {
      const chat = chats.get(run.key) ?? readPlanChat(null);
      const [first] = pendingMessages(chat);
      if (first?.wait && this.hostTryDue(first.wait)) {
        await this.takeMessages(run.key, `host-${first.key}-${first.wait.retryAt}`);
        return;
      }
      const [stop] = pendingStopsOf(chat);
      if (stop?.wait && this.hostTryDue(stop.wait)) this.takeStop?.(run.key);
    } catch (error) {
      this.logger.warn(`message turn of ${run.key} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Whether the model host wait of a message or stop has reached its next try. */
  private hostTryDue(wait: PlanChatWait): boolean {
    return wait.on === 'model-host' && this.clock.now() >= Date.parse(wait.retryAt);
  }

  /**
   * Resumes once under `key` when `ready` says so. A run a person stopped is refused by the gate.
   * Answers whether a new command was stored: false when not ready, replayed, refused, or failed.
   */
  private async resumeOnce(
    run: RunEntity,
    key: string,
    ready: () => Promise<boolean>,
    payload: Record<string, unknown> = {},
  ): Promise<boolean> {
    try {
      if (!(await ready())) return false;
      return (await this.gate.resume(run, { by: 'machine', event: key, payload })) === 'accepted';
    } catch (error) {
      this.logger.warn(`resume of ${run.key} failed: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  /**
   * A run idle with no reason is resumed after 15, 30 and 60 minutes, then handed to a person. The try is the
   * Resume a person gives; its key names the run, its attempt and the try, so a restart never sends one twice.
   */
  async resumeStalled(): Promise<void> {
    for (const { run, decision } of await this.stalls.decisions(this.claimed())) {
      try {
        if (decision.kind === 'person') {
          await this.stalls.askPerson(run, decision.reason);
        } else if (await this.resumeOnce(run, decision.key, () => Promise.resolve(true), decision.payload)) {
          await this.stalls.noteTry(run, decision);
        }
      } catch (error) {
        this.logger.warn(
          `stall of ${run.key} was not handled: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  /**
   * Docker answers and the renderer does not: the wait keeps the renderer's words and its next try moves forward, and
   * once it has lasted `RENDERER_WAIT_LIMIT_MS` a person is asked, with what was tried.
   */
  private async holdOnRenderer(key: string, detail: string): Promise<void> {
    const run = await this.runs.findRun(key);
    if (!run || !stillWaitingOnDocker(run)) return;
    const since = Date.parse(storedState(run).reason?.since ?? '');
    const waitedMs = this.clock.now() - since;
    if (!Number.isFinite(since) || waitedMs < RENDERER_WAIT_LIMIT_MS) {
      await this.refreshDockerWait(key, rendererWords(detail));
      return;
    }
    const message = rendererGaveUp({ waitedMs, everyMs: this.config.env.RECONCILE_MS, detail });
    await this.runs.change(key, (row) => {
      if (!stillWaitingOnDocker(row)) return;
      writeRunState(row, {
        status: 'waiting',
        ownerPid: null,
        reason: { code: REASON.stalled, message: reasonText(REASON.stalled, message) },
        at: this.clock.iso(),
      });
    });
  }

  /** Docker is still silent: the next try moves forward. The run is read again, and only a run that still waits is written. */
  private async refreshDockerWait(key: string, words?: string): Promise<void> {
    const run = await this.runs.findRun(key);
    if (!run || !stillWaitingOnDocker(run)) return;
    const { code, message, retryAt } = dockerWait(this.clock, this.config.env, words);
    await this.runs.change(key, (row) => {
      if (!stillWaitingOnDocker(row)) return;
      writeRunState(row, {
        status: 'waiting',
        ownerPid: null,
        reason: { code, message, retryAt },
        at: this.clock.iso(),
      });
    });
  }

  /** Docker answered: the run goes back to settling, as if its process had just died. */
  private async settleAnswered(key: string): Promise<void> {
    const run = await this.runs.findRun(key);
    if (!run || !stillWaitingOnDocker(run)) return;
    let settled = false;
    const written = await this.runs.change(key, (row) => {
      settled = stillWaitingOnDocker(row);
      if (settled) writeRunState(row, { status: 'running', ownerPid: null });
    });
    if (settled) await this.reconcile(written);
  }

  /**
   * A run whose step asked the planner goes on by itself after a restart: the resume takes the question to the planner.
   * The key names the question, so a question the planner could not settle is not resumed again and again.
   */
  private async resumeOnPlanner(run: RunEntity, facts: WaitFacts): Promise<void> {
    const [question] = pendingQuestionsOf(facts.chats.get(run.key) ?? readPlanChat(null));
    if (!question || this.claimed()(run.key)) return;
    await this.resumeOnce(run, `planner-${question.key}`, () => Promise.resolve(true));
  }

  /**
   * A run whose start was refused for its input goes on by itself after a restart: the resume asks the chain again, at
   * the level the question was at. The key names the open question, so one that nobody answers is not resumed again.
   */
  private async resumeOnInput(run: RunEntity, facts: WaitFacts): Promise<void> {
    const question = openChainQuestion(facts.chats.get(run.key) ?? readPlanChat(null));
    if (!question || this.claimed()(run.key)) return;
    await this.resumeOnce(run, `same-input-${question.key}`, () => Promise.resolve(true));
  }

  /**
   * A run waiting at the spend limit goes on by itself once its spend is under MAX_RUN_USD, after a higher MAX_RUN_USD.
   * The key names the attempt the stop cut and the limit, so a limit raised again resumes the run once more; the
   * resumed hop still passes the door.
   */
  private async resumeOnSpend(run: RunEntity, facts: WaitFacts): Promise<void> {
    if (this.claimed()(run.key)) return;
    const key = spendKey(run, facts.attempts, this.config.env.MAX_RUN_USD);
    await this.resumeOnce(run, key, () => this.gate.underSpendLimit(run));
  }

  /**
   * A split run waits between its passes. The timer resumes it only when its subtasks changed since the last pass (an
   * event was lost) or when no pass recorded them yet. At startup each such run is resumed once whatever its subtasks
   * did, with a key that names this server start, so its pass offers its ready parts to the place keeper again.
   */
  async resumeSubtaskParents(atStart = false): Promise<void> {
    for (const run of await this.runs.listRuns({ state: 'waiting', currentStep: 'implement' })) {
      if (!this.subtasks.passDue(run)) continue;
      try {
        if (atStart) await this.subtasks.resumeParent(run, `place-start-${run.key}-${SERVER_INSTANCE}`);
        else if (await this.subtasks.subtasksChanged(run))
          await this.subtasks.resumeParent(run, `subtasks-${run.revision}`);
      } catch (error) {
        this.logger.warn(`resume of ${run.key} failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
}
