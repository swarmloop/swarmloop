import { Injectable, Logger } from '@nestjs/common';
import type { OnModuleDestroy } from '@nestjs/common';
import { AppConfig } from '../config/env/env';
import { etaPhase, nextTryAt } from '../contract/views/eta';
import type { RunEta } from '../contract/views/eta';
import { parseSubtasks, SUBTASKS_KIND } from '../contract/steps/subtask';
import { Clock } from '../core/clock';
import { backgroundWork } from '../core/runtime/background-work';
import { epicEta } from '../eta/epic-eta';
import type { EtaTable, LiveRun } from '../eta/eta.types';
import { recheckAt, runEta } from '../eta/run-eta';
import { runKind } from '../eta/working-time';
import { DocumentRepository } from '../history/documents/document.repository';
import { FlowRepository } from '../history/documents/flow.repository';
import type { SeenRun } from '../history/figures/final-figures';
import { FinalFiguresStore } from '../history/figures/final-figures.store';
import { type EtaRun, RunEtaStore } from '../history/kept-figures/run-eta.store';
import { storedState } from '../history/run-state';
import { VisitRepository } from '../history/visits/visit.repository';
import { EtaRechecks } from './eta-rechecks';
import { epicTaskInputs } from './epic-task-inputs';
import { EtaSummary } from './eta-summary';
import { relaunchSteps } from './relaunch';

/** A run the keeper follows: its id, and what it last worked its estimate out from. */
interface Tracked {
  id: number;
  inputs: string;
}

/** What a change of a run is compared on: when one of these moves, the estimate may change. A split makes a run an epic. */
function inputsOf(run: SeenRun): string {
  const { state, reason } = storedState(run);
  return JSON.stringify([
    runKind(run),
    run.status,
    run.currentStep,
    run.stepStartedAt,
    etaPhase(state, reason),
    nextTryAt(reason),
    reason?.code ?? null,
    run.mergeOutcome,
  ]);
}

/**
 * The one writer of `runs.eta`, the estimate of each run that has not ended (kept figures, rule 20). It hears each change
 * of a run the wait log sees, after the wait log has recorded the run's waits, and works the estimate out only when it
 * can change: the run entered a step, a wait started or ended, the run's time in its step passed the next longer sample
 * (a moment it knows in advance and keeps a timer for), the step numbers changed, or a subtask's status or stored
 * estimate changed, which works its epic out again. An epic's estimate is the longest chain of its tasks' stored
 * estimates plus its own next steps, and its own step-table estimate is read only once no task is left; a person's wait
 * of the epic itself stays `WAITS_FOR_YOU`. Its own write comes back as a change of the run with the same inputs and works
 * nothing out. An ended run has its estimate cleared. Work is done one run after another in its own queue, which closing
 * awaits.
 */
@Injectable()
export class RunEtaKeeper implements OnModuleDestroy {
  private readonly logger = new Logger(RunEtaKeeper.name);
  private readonly tracked = new Map<string, Tracked>();
  private readonly rechecks: EtaRechecks;
  private readonly stops: (() => void)[];
  private readonly owner = backgroundWork.owner('RunEtaKeeper');
  private tail: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(
    figures: FinalFiguresStore,
    private readonly summary: EtaSummary,
    private readonly store: RunEtaStore,
    private readonly flows: FlowRepository,
    private readonly visits: VisitRepository,
    private readonly clock: Clock,
    private readonly documents: DocumentRepository,
    private readonly config: AppConfig,
  ) {
    this.rechecks = new EtaRechecks(clock);
    this.stops = [figures.onRunSeen((run) => this.hear(run)), summary.onChanged(() => this.workAll())];
  }

  /**
   * Resolves when the work queued so far is done, and the work that this work queues while it runs (such as the re-work
   * of a subtask's epic that `keep()` queues) is done too.
   */
  idle(): Promise<void> {
    return this.owner.settled();
  }

  async onModuleDestroy(): Promise<void> {
    this.closed = true;
    for (const stop of this.stops) stop();
    this.rechecks.stop();
    await this.owner.settled();
  }

  private hear(run: SeenRun): void {
    const inputs = inputsOf(run);
    if (this.closed || this.tracked.get(run.key)?.inputs === inputs) return;
    this.tracked.set(run.key, { id: run.id, inputs });
    this.enqueue(run.id);
    if (typeof run.parentRunId === 'number') this.enqueue(run.parentRunId);
  }

  /** The step numbers changed: every run followed has its estimate worked out again. */
  private workAll(): void {
    for (const { id } of this.tracked.values()) this.enqueue(id);
  }

  private enqueue(runId: number): void {
    if (this.closed) return;
    this.tail = this.owner.track(
      this.tail
        .then(() => this.work(runId))
        .catch((error: unknown) => {
          this.logger.warn(`Run estimate failed: ${error instanceof Error ? error.message : String(error)}`);
          // The next change of the run, or of the step numbers, works it out again from scratch.
          for (const [key, followed] of this.tracked) if (followed.id === runId) this.tracked.delete(key);
        }),
    );
  }

  private async work(runId: number): Promise<void> {
    const facts = await this.store.factsOf(runId);
    if (!facts) {
      for (const [key, followed] of this.tracked) if (followed.id === runId) this.forget(key);
      return;
    }
    const { run } = facts;
    const { state, reason } = storedState(run);
    const phase = etaPhase(state, reason);
    if (phase === 'ended') {
      await this.keep(run, null);
      this.forget(run.key);
      return;
    }
    const table = await this.summary.table();
    const live: LiveRun = {
      kind: runKind(run),
      state,
      reason,
      currentStep: run.currentStep,
      stepStartedAt: run.stepStartedAt,
      stepEnteredAt: facts.enteredAt,
      waits: facts.waits,
      relaunch: (await relaunchSteps(this.flows, this.visits, [run.id])).get(run.id),
    };
    const now = this.clock.iso();
    const own = runEta(live, table, now);
    const epic = live.kind === 'epic' && phase !== 'person';
    const estimate = epic && own ? await this.epicEstimate(run, own, table, now) : own;
    await this.keep(run, estimate ?? null);
    const next = recheckAt(live, table, now);
    if (next === null || this.closed) this.rechecks.clear(run.key);
    else this.rechecks.arm(run.key, next, () => this.enqueue(run.id));
  }

  /** The estimate of an epic: the longest chain of its tasks' stored estimates, plus its own next steps; its own once no task is left. */
  private async epicEstimate(run: EtaRun, own: RunEta, table: EtaTable, now: string): Promise<RunEta> {
    const plan = parseSubtasks(await this.documents.latestBody(run.key, SUBTASKS_KIND));
    const tasks = epicTaskInputs(plan, await this.store.tasksOf(run.id), Date.parse(now));
    return epicEta(run.currentStep, own, tasks, table, this.config.env.SUBTASKS_PARALLEL, now) ?? own;
  }

  /** Stores the estimate of a run. A subtask whose estimate changed moves its epic's, so the epic is worked out again. */
  private async keep(run: EtaRun, eta: RunEta | null): Promise<void> {
    const changed = await this.store.keep(run, eta);
    if (changed && typeof run.parentRunId === 'number') this.enqueue(run.parentRunId);
  }

  private forget(key: string): void {
    this.tracked.delete(key);
    this.rechecks.clear(key);
  }
}
