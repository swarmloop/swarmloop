import type { RunEta } from '../../../contract/views/eta';
import type { EtaTable, LiveRun } from '../../../eta/eta.types';
import type { RunBacklog } from '../../../contract/backlog/backlog';
import type { RunSummary } from '../../../contract/api';
import type { PhaseTimes } from '../../../core/output/phase-times';
import type { Clock } from '../../../core/clock';
import type { AppConfig } from '../../../config/env/env';
import type { Subtask } from '../../../contract/steps/subtask';
import type { AgentCallRepository } from '../../../history/agent-calls/agent-call.repository';
import type { BacklogRepository } from '../../../history/backlog/backlog.repository';
import type { CommandRepository } from '../../../history/commands/command.repository';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { FlowRepository } from '../../../history/documents/flow.repository';
import type { FinalFiguresStore } from '../../../history/figures/final-figures.store';
import type { ListedRun } from '../../../history/runs/reads/listed-runs';
import type { RunRepository } from '../../../history/runs/run.repository';
import { parsePassFailure } from '../../../history/waits/pass-failure';
import type { VisitRepository } from '../../../history/visits/visit.repository';
import type { RunWaitEntity } from '../../../history/waits/run-wait.entity';
import type { RunWaitLog } from '../../../history/waits/run-wait.log';
import type { PipelineService } from '../../../pipeline/pipeline.service';
import { epicTotal } from '../../../steps/shared/epics/epic-total';
import { runName } from '../../run-view/flow/flow';
import { listPlans, listStates } from '../../run-view/list-state';
import { mergeWaits } from '../../run-view/flow/merge-wait';
import { ownStates, type OwnState } from '../../run-view/own-state';
import { requirementBodies, viewTitle } from '../../run-view/run-title';
import { listExtras } from '../../run-view/status';
import { relaunchSteps } from '../../run-view/flow/relaunch';
import { stepProgress } from '../run-list-figures';
import { liveRunOf, runViewEta } from '../../run-view/run-eta';

/** What the assembly reads its facts from. */
interface AssemblyDeps {
  runs: RunRepository;
  documents: DocumentRepository;
  commands: CommandRepository;
  backlogs: BacklogRepository;
  pipeline: PipelineService;
  clock: Clock;
  waitLog: RunWaitLog;
  flows: FlowRepository;
  visits: VisitRepository;
  config: AppConfig;
  calls: AgentCallRepository;
  figures: FinalFiguresStore;
}

/** What is read from the database for one run, and the claim its state was worked out with. */
export interface KeptRun {
  run: ListedRun;
  durationMs: number;
  requirements: string | undefined;
  /** The tasks of its latest plan; only a run that can hold a plan has them. */
  plan: Subtask[] | undefined;
  own: OwnState;
  /** The stretches the run waited in; read only while the run has not ended. */
  waits: RunWaitEntity[];
  /** The steps the run's open relaunch still has to run; read only while the run has not ended. */
  relaunch: string[] | undefined;
  label: RunBacklog | undefined;
  /** What the run's rows in the log cost; read again on each list read only while the run can still gain rows. */
  usd: number;
  claimed: boolean;
}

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
    this.keyOfId.delete(run.id);
    if (typeof run.parentRunId === 'number') this.children.get(run.parentRunId)?.delete(key);
  }

  childrenOf(run: ListedRun): ListedRun[] {
    return [...(this.children.get(run.id)?.values() ?? [])];
  }

  parentOf(run: ListedRun): KeptRun | undefined {
    return typeof run.parentRunId === 'number' ? this.kept.get(this.keyOfId.get(run.parentRunId) ?? '') : undefined;
  }

  /** Reads what the database holds of these runs, with today's functions, and keeps it. A run that is done has its cost and time stored on its row. */
  async load(runs: ListedRun[], phases: PhaseTimes): Promise<void> {
    if (runs.length === 0) return;
    this.index(runs);
    const childrenOf = new Map<number, ListedRun[]>();
    for (const run of runs) {
      const children = this.childrenOf(run);
      if (children.length > 0) childrenOf.set(run.id, children);
    }
    const claimed = new Map(runs.map((run) => [run.key, this.deps.pipeline.claimed(run.key)]));
    const { plans, requirements } = await phases.time('documents', async () => ({
      plans: await listPlans(this.deps.documents, runs, childrenOf),
      requirements: await requirementBodies(this.deps.documents, runs),
    }));
    const stored = await phases.time('figures', () => this.deps.figures.of(runs));
    const open = runs.filter((run) => !stored.has(run.key));
    const { durations, states, labels } = await phases.time('states', async () => ({
      durations:
        open.length === 0 ? new Map<number, number>() : await this.deps.runs.durationByRun(open.map((run) => run.id)),
      states: await ownStates({ commands: this.deps.commands }, runs, (key) => claimed.get(key) ?? false),
      labels: await this.deps.backlogs.labelsFor(runs.map((run) => run.key)),
    }));
    const unended = runs.filter((run) => run.status !== 'done').map((run) => run.id);
    const { waits, relaunches } = await phases.time('waits', async () => ({
      waits: await this.deps.waitLog.waitsOf(unended),
      relaunches: await relaunchSteps(this.deps.flows, this.deps.visits, unended),
    }));
    const costs = await phases.time('spend', () => this.deps.calls.spendOfRuns(open.map((run) => run.key)));
    for (const run of runs) {
      this.kept.set(run.key, {
        run,
        durationMs: stored.get(run.key)?.durationMs ?? durations.get(run.id) ?? 0,
        requirements: requirements.get(run.id),
        plan: plans.get(run.key),
        own: states.get(run.key) as OwnState,
        waits: waits.get(run.id) ?? [],
        relaunch: relaunches.get(run.id),
        label: labels.get(run.key),
        usd: stored.get(run.key)?.usd ?? costs.get(run.key) ?? 0,
        claimed: claimed.get(run.key) ?? false,
      });
    }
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

  /** The estimate of a run, from the kept facts of the run and of its tasks' runs; `null` waits for a person. */
  private etaOf(entry: KeptRun, children: ListedRun[], table: EtaTable): RunEta | undefined {
    const lives = new Map<string, LiveRun>();
    for (const child of children) {
      const kept = this.kept.get(child.key);
      if (child.taskId && kept) lives.set(child.taskId, liveRunOf(child, kept.own, kept.waits, kept.relaunch));
    }
    const live = liveRunOf(entry.run, entry.own, entry.waits, entry.relaunch);
    return runViewEta(live, entry.plan, lives, table, this.deps.config.env.SUBTASKS_PARALLEL, this.deps.clock.now());
  }
}
