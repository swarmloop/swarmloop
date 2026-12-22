import { Injectable } from '@nestjs/common';
import type { OnModuleDestroy } from '@nestjs/common';
import type { EtaTable, FinishedRunInput } from '../eta/eta.types';
import { stepNumbers } from '../eta/step-numbers';
import { backgroundWork } from '../core/runtime/background-work';
import type { FinalFigures, SeenRun } from '../history/figures/final-figures';
import { FinalFiguresStore } from '../history/figures/final-figures.store';
import {
  countsForEstimates,
  EtaHistoryRepository,
  finishedRunOf,
  kindOf,
  type FinishedRun,
} from '../history/stats/eta-history.repository';

/** How many finished runs of each kind the step numbers are read from. */
const RUNS_PER_KIND = 200;

type Windows = Record<FinishedRun['kind'], FinishedRun[]>;

function inputsOf(runs: FinishedRun[]): FinishedRunInput[] {
  return runs.map((run) => ({
    createdAt: run.createdAt,
    lastFinishedAt: run.steps.reduce<string | null>(
      (latest, step) => (latest && latest > step.lastFinishedAt ? latest : step.lastFinishedAt),
      null,
    ),
    mergedAt: run.mergedAt,
    parentRunId: run.kind === 'subtask' ? String(run.id) : null,
    epicAt: run.kind === 'epic' ? run.createdAt : null,
    entries: run.steps.map((step) => ({ step: step.step, startedAt: step.enteredAt, finishedAt: step.lastFinishedAt })),
    waits: run.waits,
  }));
}

/** Whether two entries of one run say the same: a run that went back and was done again has other steps and waits. */
function sameEntry(a: FinishedRun, b: FinishedRun): boolean {
  return JSON.stringify([a.mergedAt, a.steps, a.waits]) === JSON.stringify([b.mergedAt, b.steps, b.waits]);
}

/** Whether `a` is older than `b`, in the order the history reads runs: newest created first, the later id first. */
function olderThan(a: FinishedRun, b: FinishedRun): boolean {
  return a.createdAt < b.createdAt || (a.createdAt === b.createdAt && a.id < b.id);
}

/**
 * The step numbers the estimates are read from, kept in memory. The newest finished runs of each kind are read once, on
 * the first read, with the figures stored on them. From then on each change of a run that the figures store hears
 * puts that run into its kind's window, or takes it out when it is not done or no longer counts, and the numbers are worked out again
 * from the windows in memory. Reads run one after another.
 */
@Injectable()
export class EtaSummary implements OnModuleDestroy {
  private windows: Windows | undefined;
  /** What was heard before the first read ended, by run id: the run's kind and its entry, or null when it does not count. */
  private early = new Map<number, { kind: FinishedRun['kind']; entry: FinishedRun | null }>();
  private cached: EtaTable | undefined;
  private readonly changed: (() => void)[] = [];
  private readonly unsubscribe: () => void;
  private tail: Promise<unknown> = Promise.resolve();
  private readonly work = backgroundWork.owner('EtaSummary');

  constructor(
    private readonly history: EtaHistoryRepository,
    figures: FinalFiguresStore,
  ) {
    this.unsubscribe = figures.onRunSeen((run, made) => this.hear(run, made));
  }

  async onModuleDestroy(): Promise<void> {
    this.unsubscribe();
    await this.work.settled();
  }

  /** Calls `listener` when a run heard after the first read enters or leaves a window, so the numbers are different; the result stops the calls. */
  onChanged(listener: () => void): () => void {
    this.changed.push(listener);
    return () => {
      const at = this.changed.indexOf(listener);
      if (at >= 0) this.changed.splice(at, 1);
    };
  }

  table(): Promise<EtaTable> {
    const next = this.tail.then(() => this.read());
    this.tail = this.work.track(next.catch(() => undefined));
    return next;
  }

  private async read(): Promise<EtaTable> {
    if (!this.windows) await this.load();
    const windows = this.windows as Windows;
    this.cached ??= stepNumbers(inputsOf([...windows.subtask, ...windows.epic, ...windows.plain]));
    return this.cached;
  }

  private async load(): Promise<void> {
    const windows: Windows = { subtask: [], epic: [], plain: [] };
    for (const run of await this.history.finishedRuns(RUNS_PER_KIND)) windows[run.kind].push(run);
    this.windows = windows;
    for (const [id, { kind, entry }] of this.early) this.apply(kind, id, entry);
    this.early.clear();
    this.cached = undefined;
  }

  private hear(run: SeenRun, figures: FinalFigures | null): void {
    const kind = kindOf(run);
    const entry = figures && countsForEstimates(kind, run) ? finishedRunOf(kind, run, figures) : null;
    if (!this.windows) this.early.set(run.id, { kind, entry });
    else if (this.apply(kind, run.id, entry)) {
      this.cached = undefined;
      for (const listener of [...this.changed]) listener();
    }
  }

  /** Puts the run into its kind's window, or takes it out when it has no entry. True when the window changed. */
  private apply(kind: FinishedRun['kind'], id: number, entry: FinishedRun | null): boolean {
    const window = (this.windows as Windows)[kind];
    const at = window.findIndex((run) => run.id === id);
    if (at >= 0 && entry && sameEntry(window[at], entry)) return false;
    if (at >= 0) window.splice(at, 1);
    if (!entry) return at >= 0;
    const place = window.findIndex((run) => olderThan(run, entry));
    window.splice(place < 0 ? window.length : place, 0, entry);
    const dropped = window.length > RUNS_PER_KIND ? window.pop() : undefined;
    return at >= 0 || dropped?.id !== id;
  }
}
