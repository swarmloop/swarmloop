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
import { runEta } from '../eta/run-eta';
import { runKind } from '../eta/working-time';
import { DocumentRepository } from '../history/documents/document.repository';
import { FlowRepository } from '../history/documents/flow.repository';
import type { SeenRun } from '../history/figures/final-figures';
import type { RunEntity } from '../history/runs/run.entity';
import { FinalFiguresStore } from '../history/figures/final-figures.store';
import { type EtaRun, etaColumn, RunEtaStore } from '../history/kept-figures/run-eta.store';
import { storedState } from '../history/run-state';
import { VisitRepository } from '../history/visits/visit.repository';
import { epicTaskInputs } from './epic-task-inputs';
import { EtaSummary } from './eta-summary';
import { PlaceKeeper } from './places/place-keeper';
import { relaunchSteps } from './relaunch';

/**
 * A run the keeper has heard: its id, and what it last worked its estimate out from.
 * A run that has not started has no estimate to work out again when the step numbers change.
 */
interface Tracked {
  id: number;
  inputs: string;
  started: boolean;
  /** The row of the run as it was last heard. It shows its estimate only when a writer of the run's row gave it. */
  row: SeenRun & Partial<Pick<RunEntity, 'eta'>>;
  /** The estimate column this keeper stored last: a row heard before that write may not show it. */
  kept?: { eta: string | null };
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
 * can change: the run enters a step, a wait starts or ends, it is relaunched, a part of it starts, ends or has its
 * estimate changed (which works its epic out again), or the step numbers change. It arms no timer: time that passes is
 * counted by the one who shows the estimate. A run with no visit yet has no estimate: it is stored as none, its inputs
 * are kept so that its own write works nothing out, and a change of the step numbers leaves it out. An epic's estimate is the longest chain of its tasks' stored
 * estimates plus its own next steps, and its own step-table estimate is read only once no task is left; a wait of the
 * epic itself on a person or its planner stays `WAITS_FOR_YOU` or `HELD_BY_PLANNER`. Its own write comes back as a change of the run with the same inputs and works
 * nothing out. An ended run has its estimate cleared. Work is done one run after another in its own queue, which closing
 * awaits.
 */
@Injectable()
export class RunEtaKeeper implements OnModuleDestroy {
  private readonly logger = new Logger(RunEtaKeeper.name);
  private readonly tracked = new Map<string, Tracked>();
  private readonly stops: (() => void)[];
  private readonly owner = backgroundWork.owner('RunEtaKeeper');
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
    private readonly places: PlaceKeeper,
  ) {
    this.stops = [figures.onRunSeen((run) => this.hear(run)), summary.onChanged(() => this.workAll())];
  }

  async onModuleDestroy(): Promise<void> {
    this.closed = true;
    for (const stop of this.stops) stop();
    await this.owner.close();
  }

  private hear(run: Tracked['row']): void {
    const inputs = inputsOf(run);
    const followed = this.tracked.get(run.key);
    if (this.closed) return;
    if (followed?.inputs === inputs) {
      followed.row = run;
      return;
    }
    this.tracked.set(run.key, { id: run.id, inputs, started: true, row: run, kept: followed?.kept });
    this.enqueue(run.id);
    if (typeof run.parentRunId === 'number') this.enqueue(run.parentRunId);
  }

  /** The step numbers changed: every run that has started has its estimate worked out again. */
  private workAll(): void {
    for (const { id, started } of this.tracked.values()) if (started) this.enqueue(id);
  }

  private enqueue(runId: number): void {
    if (this.closed) return;
    void this.owner
      .queue(() => this.work(runId))
      .catch((error: unknown) => {
        this.logger.warn(`Run estimate failed: ${error instanceof Error ? error.message : String(error)}`);
        // The next change of the run, or of the step numbers, works it out again from scratch.
        for (const [key, followed] of this.tracked) if (followed.id === runId) this.tracked.delete(key);
      });
  }

  private followedBy(runId: number): Tracked | undefined {
    return [...this.tracked.values()].find((followed) => followed.id === runId);
  }

  /** The run as the last change showed it, with the estimate this keeper stored since; none when that change carried no estimate. */
  private heardRun(runId: number): EtaRun | undefined {
    const followed = this.followedBy(runId);
    if (!followed || followed.row.eta === undefined) return undefined;
    return { ...followed.row, eta: followed.kept ? followed.kept.eta : followed.row.eta };
  }

  private async work(runId: number): Promise<void> {
    const facts = await this.store.factsOf(runId, this.heardRun(runId));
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
    if (run.stepStartedAt === null && (await this.visits.lastStat(run.id)) === null) {
      await this.keep(run, null);
      const followed = this.tracked.get(run.key);
      if (followed) followed.started = false;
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
    const epic = live.kind === 'epic' && phase !== 'person' && phase !== 'held';
    const estimate = epic && own ? await this.epicEstimate(run, own, table, now) : own;
    await this.keep(run, estimate ?? null);
  }

  /**
   * The estimate of an epic: the longest chain of its tasks' stored estimates, plus its own next steps; its own once no task is left.
   * The tasks share `RUNS_PARALLEL` among the runs that hold a place now, at least 1, read from the place keeper's memory.
   */
  private async epicEstimate(run: EtaRun, own: RunEta, table: EtaTable, now: string): Promise<RunEta> {
    const plan = parseSubtasks(await this.documents.latestBody(run.key, SUBTASKS_KIND));
    const tasks = epicTaskInputs(plan, await this.store.tasksOf(run.id), Date.parse(now));
    const parallel = Math.max(1, this.config.env.RUNS_PARALLEL / Math.max(1, this.places.held()));
    return epicEta(run.currentStep, own, tasks, table, parallel, now) ?? own;
  }

  /** Stores the estimate of a run. A subtask whose estimate changed moves its epic's, so the epic is worked out again. */
  private async keep(run: EtaRun, eta: RunEta | null): Promise<void> {
    const changed = await this.store.keep(run, eta);
    const followed = changed ? this.followedBy(run.id) : undefined;
    if (followed) followed.kept = { eta: etaColumn(eta) };
    if (changed && typeof run.parentRunId === 'number') this.enqueue(run.parentRunId);
  }

  private forget(key: string): void {
    this.tracked.delete(key);
  }
}
