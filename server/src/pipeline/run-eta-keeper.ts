import { Injectable, Logger } from '@nestjs/common';
import type { OnModuleDestroy } from '@nestjs/common';
import { etaPhase, nextTryAt } from '../contract/views/eta';
import { Clock } from '../core/clock';
import type { LiveRun } from '../eta/eta.types';
import { recheckAt, runEta } from '../eta/run-eta';
import { runKind } from '../eta/working-time';
import { FlowRepository } from '../history/documents/flow.repository';
import type { SeenRun } from '../history/figures/final-figures';
import { FinalFiguresStore } from '../history/figures/final-figures.store';
import { RunEtaStore } from '../history/kept-figures/run-eta.store';
import { storedState } from '../history/run-state';
import { VisitRepository } from '../history/visits/visit.repository';
import { EtaRechecks } from './eta-rechecks';
import { EtaSummary } from './eta-summary';
import { relaunchSteps } from './relaunch';

/** A run the keeper follows: its id, and what it last worked its estimate out from. */
interface Tracked {
  id: number;
  inputs: string;
}

/** What a change of a run is compared on: when one of these moves, the estimate may change. */
function inputsOf(run: SeenRun): string {
  const { state, reason } = storedState(run);
  return JSON.stringify([run.status, run.currentStep, run.stepStartedAt, etaPhase(state, reason), nextTryAt(reason)]);
}

/**
 * The one writer of `runs.eta`, the estimate of each run that has not ended (kept figures, rule 20). It hears each change
 * of a run the wait log sees, after the wait log has recorded the run's waits, and works the estimate out only when it
 * can change: the run entered a step, a wait started or ended, the run's time in its step passed the next longer sample
 * (a moment it knows in advance and keeps a timer for), or the step numbers changed. Its own write comes back as a change
 * of the run with the same inputs and works nothing out. An ended run has its estimate cleared. Work is done one run
 * after another in its own queue, which closing awaits.
 */
@Injectable()
export class RunEtaKeeper implements OnModuleDestroy {
  private readonly logger = new Logger(RunEtaKeeper.name);
  private readonly tracked = new Map<string, Tracked>();
  private readonly rechecks: EtaRechecks;
  private readonly stops: (() => void)[];
  private tail: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(
    figures: FinalFiguresStore,
    private readonly summary: EtaSummary,
    private readonly store: RunEtaStore,
    private readonly flows: FlowRepository,
    private readonly visits: VisitRepository,
    private readonly clock: Clock,
  ) {
    this.rechecks = new EtaRechecks(clock);
    this.stops = [figures.onRunSeen((run) => this.hear(run)), summary.onChanged(() => this.workAll())];
  }

  /** Resolves when the work queued so far is done. */
  idle(): Promise<void> {
    return this.tail;
  }

  async onModuleDestroy(): Promise<void> {
    this.closed = true;
    for (const stop of this.stops) stop();
    this.rechecks.stop();
    await this.tail;
  }

  private hear(run: SeenRun): void {
    const inputs = inputsOf(run);
    if (this.closed || this.tracked.get(run.key)?.inputs === inputs) return;
    this.tracked.set(run.key, { id: run.id, inputs });
    this.enqueue(run.id);
  }

  /** The step numbers changed: every run followed has its estimate worked out again. */
  private workAll(): void {
    for (const { id } of this.tracked.values()) this.enqueue(id);
  }

  private enqueue(runId: number): void {
    if (this.closed) return;
    this.tail = this.tail
      .then(() => this.work(runId))
      .catch((error: unknown) => {
        this.logger.warn(`Run estimate failed: ${error instanceof Error ? error.message : String(error)}`);
        // The next change of the run, or of the step numbers, works it out again from scratch.
        for (const [key, followed] of this.tracked) if (followed.id === runId) this.tracked.delete(key);
      });
  }

  private async work(runId: number): Promise<void> {
    const facts = await this.store.factsOf(runId);
    if (!facts) {
      for (const [key, followed] of this.tracked) if (followed.id === runId) this.forget(key);
      return;
    }
    const { run } = facts;
    const { state, reason } = storedState(run);
    if (etaPhase(state, reason) === 'ended') {
      await this.store.keep(run, null);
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
    await this.store.keep(run, runEta(live, table, now) ?? null);
    const next = recheckAt(live, table, now);
    if (next === null || this.closed) this.rechecks.clear(run.key);
    else this.rechecks.arm(run.key, next, () => this.enqueue(run.id));
  }

  private forget(key: string): void {
    this.tracked.delete(key);
    this.rechecks.clear(key);
  }
}
