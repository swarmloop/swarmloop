import type { RunEta } from '../../../contract/views/eta';
import type { TaskRunState } from '../../../contract/steps/subtask';
import type { EtaTable } from '../../../eta/eta.types';
import type { RunSummary } from '../../../contract/api';
import type { PhaseTimes } from '../../../core/output/phase-times';
import type { Subtask } from '../../../contract/steps/subtask';
import type { ListedRun } from '../../../history/runs/reads/listed-runs';
import { storedEta } from '../../../history/kept-figures/run-eta.store';
import { parsePassFailure } from '../../../history/waits/pass-failure';
import { epicTotal } from '../../../steps/shared/epics/epic-total';
import { runName } from '../../run-view/flow/flow';
import { listStates } from '../../run-view/list-state';
import { mergeWaits } from '../../run-view/flow/merge-wait';
import type { OwnState } from '../../run-view/own-state';
import { viewTitle } from '../../run-view/run-title';
import { listExtras } from '../../run-view/status';
import { stepProgress } from '../run-list-figures';
import { runViewEta } from '../../run-view/run-eta';
import { ALL_PARTS, type RowPart } from './change-parts';
import { holdsPlan, readParts, type AssemblyDeps, type KeptRun } from './row-parts';

/** Newest first, like `listRuns`. */
function newestFirst(a: ListedRun, b: ListedRun): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
  return b.id - a.id;
}

/** The facts kept of every run of the list, the indexes over them, and the rows put together from them. */
export class RowAssembly {
  readonly kept = new Map<string, KeptRun>();
  private readonly keyOfId = new Map<number, string>();
  private readonly children = new Map<number, Map<string, ListedRun>>();

  constructor(private readonly deps: AssemblyDeps) {}

  /** Drops every kept run and index: the next load builds them again. */
  clear(): void {
    this.kept.clear();
    this.keyOfId.clear();
    this.children.clear();
  }

  index(runs: ListedRun[]): void {
    for (const run of runs) {
      this.keyOfId.set(run.id, run.key);
      if (typeof run.parentRunId === 'number') {
        const siblings = this.children.get(run.parentRunId) ?? new Map<string, ListedRun>();
        siblings.set(run.key, run);
        this.children.set(run.parentRunId, siblings);
      }
    }
  }

  /** Drops a run that is gone from the list and from both indexes. */
  forget(key: string): void {
    const run = this.kept.get(key)?.run;
    if (!run) return;
    this.kept.delete(key);
    this.unindex(run);
  }

  private unindex(run: ListedRun): void {
    this.keyOfId.delete(run.id);
    if (typeof run.parentRunId === 'number') this.children.get(run.parentRunId)?.delete(run.key);
  }

  childrenOf(run: ListedRun): ListedRun[] {
    return [...(this.children.get(run.id)?.values() ?? [])];
  }

  parentOf(run: ListedRun): KeptRun | undefined {
    return typeof run.parentRunId === 'number' ? this.kept.get(this.keyOfId.get(run.parentRunId) ?? '') : undefined;
  }

  /** Reads every part of these runs, with today's functions, and keeps them. A run that is done has its cost and time stored on its row. */
  async load(runs: ListedRun[], phases: PhaseTimes): Promise<void> {
    if (runs.length === 0) return;
    this.index(runs);
    const patches = await readParts(this.deps, runs, new Set(ALL_PARTS), this.childrenByParent(runs), phases);
    for (const run of runs) this.kept.set(run.key, { run, ...patches.get(run.key) } as KeptRun);
  }

  /**
   * Reads again only these parts of runs the list keeps, with the run rows as they are now, and moves each run under
   * its new parent. A run not kept yet is loaded whole. A run that now holds a plan it has none of reads it too.
   */
  async refresh(runs: ListedRun[], parts: ReadonlySet<RowPart>, phases: PhaseTimes): Promise<void> {
    const known = runs.filter((run) => this.kept.has(run.key));
    await this.load(
      runs.filter((run) => !this.kept.has(run.key)),
      phases,
    );
    if (known.length === 0) return;
    for (const run of known) this.unindex((this.kept.get(run.key) as KeptRun).run);
    this.index(known);
    const childrenOf = this.childrenByParent(known);
    const needsPlan = known.some(
      (run) => !(this.kept.get(run.key) as KeptRun).plan && holdsPlan(run, childrenOf.has(run.id)),
    );
    const wanted = needsPlan ? new Set<RowPart>([...parts, 'plan']) : parts;
    const patches = await readParts(this.deps, known, wanted, childrenOf, phases);
    for (const run of known) Object.assign(this.kept.get(run.key) as KeptRun, { run }, patches.get(run.key));
  }

  private childrenByParent(runs: ListedRun[]): Map<number, ListedRun[]> {
    const childrenOf = new Map<number, ListedRun[]>();
    for (const run of runs) {
      const children = this.childrenOf(run);
      if (children.length > 0) childrenOf.set(run.id, children);
    }
    return childrenOf;
  }

  /** Puts the rows of these entries together from the kept facts and the indexes, in memory, newest first. */
  rowsOf(entries: KeptRun[], table: EtaTable): RunSummary[] {
    const sorted = [...entries].sort((a, b) => newestFirst(a.run, b.run));
    const runs = sorted.map((entry) => entry.run);
    const childrenOf = new Map<number, ListedRun[]>();
    const plans = new Map<string, Subtask[]>();
    const owns = new Map<string, OwnState>();
    const take = (entry: KeptRun | undefined): void => {
      if (!entry) return;
      owns.set(entry.run.key, entry.own);
      if (entry.plan) plans.set(entry.run.key, entry.plan);
    };
    for (const entry of sorted) {
      const children = this.childrenOf(entry.run).sort(newestFirst);
      if (children.length > 0) childrenOf.set(entry.run.id, children);
      take(entry);
      take(this.parentOf(entry.run));
      for (const child of children) take(this.kept.get(child.key));
    }
    const keys = this.keyOfId;
    const waits = mergeWaits(plans, runs, keys);
    const usdOf = (run: Pick<ListedRun, 'key'>): number => this.kept.get(run.key)?.usd ?? 0;
    const states = listStates(runs, { keys, childrenOf, plans }, owns);
    return sorted.map((entry) => {
      const { run, durationMs, requirements, label } = entry;
      const children = childrenOf.get(run.id) ?? [];
      const eta = this.etaOf(entry, children, table);
      return {
        key: run.key,
        name: runName(run.key, run.briefHead),
        title: viewTitle(run, requirements ?? null),
        status: run.status,
        currentStep: run.currentStep,
        createdAt: run.createdAt,
        updatedAt: run.updatedAt,
        stepStartedAt: run.stepStartedAt,
        durationMs,
        usd: usdOf(run),
        lastPassFailure: parsePassFailure(run.lastPassFailure),
        ...listExtras(run, keys),
        ...(label ? { backlog: label } : {}),
        ...waits.get(run.key),
        ...states[run.key],
        ...(run.endedAt ? { endedAt: run.endedAt } : {}),
        ...(children.length === 0
          ? { steps: stepProgress({ status: run.status, currentStep: run.currentStep, state: states[run.key].state }) }
          : {}),
        ...epicTotal(run, children, usdOf, this.deps.clock.now()),
        ...(eta ? { eta } : {}),
      };
    });
  }

  /** The estimate of a run, from the stored estimates of the run and of its tasks' runs; `undefined` when it has none. */
  private etaOf(entry: KeptRun, children: ListedRun[], table: EtaTable): RunEta | undefined {
    const now = this.deps.clock.now();
    const states = new Map<string, TaskRunState>();
    const etas = new Map<string, RunEta>();
    for (const child of children) {
      const kept = this.kept.get(child.key);
      if (!child.taskId || !kept) continue;
      states.set(child.taskId, { ...kept.own, currentStep: child.currentStep });
      const eta = storedEta(child.eta, now);
      if (eta) etas.set(child.taskId, eta);
    }
    const { run } = entry;
    return runViewEta(
      storedEta(run.eta, now),
      run.currentStep,
      entry.plan,
      states,
      etas,
      table,
      this.deps.config.env.SUBTASKS_PARALLEL,
      now,
    );
  }
}
