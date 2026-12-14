import { Injectable, Optional, type OnModuleDestroy } from '@nestjs/common';
import { In } from 'typeorm';
import { AppConfig } from '../../../config/env/env';
import { Clock } from '../../../core/clock';
import type { RunEta } from '../../../contract/views/eta';
import type { EtaTable, LiveRun } from '../../../eta/eta.types';
import type { RunBacklog } from '../../../contract/backlog/backlog';
import type { RunsView, RunSummary } from '../../../contract/api';
import { PhaseTimes } from '../../../core/output/phase-times';
import type { Subtask } from '../../../contract/steps/subtask';
import { AgentCallRepository } from '../../../history/agent-calls/agent-call.repository';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { CommandRepository } from '../../../history/commands/command.repository';
import { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import { FlowRepository } from '../../../history/documents/flow.repository';
import { FinalFiguresStore } from '../../../history/figures/final-figures.store';
import { RunRepository } from '../../../history/runs/run.repository';
import { parsePassFailure } from '../../../history/waits/pass-failure';
import { runOver } from '../../../history/runs/run-over';
import { VisitRepository } from '../../../history/visits/visit.repository';
import type { RunWaitEntity } from '../../../history/waits/run-wait.entity';
import { RunWaitLog } from '../../../history/waits/run-wait.log';
import { LiveHub } from '../../../live/live.hub';
import { PipelineService } from '../../../pipeline/pipeline.service';
import { epicTotal } from '../../../steps/shared/epics/epic-total';
import { runName } from '../../run-view/flow/flow';
import { listPlans, listStates } from '../../run-view/list-state';
import { mergeWaits } from '../../run-view/flow/merge-wait';
import { ownStates, type OwnState } from '../../run-view/own-state';
import { requirementBodies, viewTitle } from '../../run-view/run-title';
import { listExtras } from '../../run-view/status';
import { EtaSummary } from '../../../pipeline/eta-summary';
import { relaunchSteps } from '../../run-view/flow/relaunch';
import { stepProgress } from '../run-list-figures';
import { liveRunOf, runViewEta } from '../../run-view/run-eta';

/** What is read from the database for one run, and the claim its state was worked out with. */
interface KeptRun {
  run: RunEntity;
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
function newestFirst(a: RunEntity, b: RunEntity): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
  return b.id - a.id;
}

/**
 * The run list, kept in memory: one row of database facts per run, built on the first read. A change of a run
 * re-reads only that run (and its parent, for a subtask); each read puts the rows together with the parts that
 * cross runs or move with time, so the list reads as a fresh build would.
 */
@Injectable()
export class RunListRows implements OnModuleDestroy {
  private readonly kept = new Map<string, KeptRun>();
  private readonly dirty = new Set<string>();
  /** Runs any re-read read again, a page read's included; only `update` reports and drains them. */
  private readonly moved = new Set<string>();
  /** Runs any re-read forgot; only `update` reports and drains them, so a page read cannot swallow a removal. */
  private readonly gone = new Set<string>();
  private readonly keyOfId = new Map<number, string>();
  private readonly children = new Map<number, Map<string, RunEntity>>();
  private built = false;
  private tail: Promise<unknown> = Promise.resolve();
  private stop: (() => void) | undefined;

  constructor(
    private readonly runs: RunRepository,
    private readonly documents: DocumentRepository,
    private readonly commands: CommandRepository,
    private readonly backlogs: BacklogRepository,
    private readonly pipeline: PipelineService,
    private readonly clock: Clock,
    private readonly etaSummary: EtaSummary,
    private readonly waitLog: RunWaitLog,
    private readonly flows: FlowRepository,
    private readonly visits: VisitRepository,
    private readonly config: AppConfig,
    private readonly calls: AgentCallRepository,
    private readonly figures: FinalFiguresStore,
    @Optional() private readonly live?: LiveHub,
  ) {}

  onModuleDestroy(): void {
    this.stop?.();
  }

  /** The list, built as a fresh read would. Reads run one after another. */
  read(): Promise<{ view: RunsView }> {
    const next = this.tail.then(async () => {
      const phases = new PhaseTimes(this.clock);
      await this.waitLog.settled();
      const table = await this.etaSummary.table();
      await this.refresh(phases);
      await this.refreshSpend();
      return { view: { runs: this.rowsOf([...this.kept.values()], table) } };
    });
    this.tail = next.catch(() => undefined);
    return next;
  }

  /**
   * The rows of these changed keys and of the runs that moved, with their parents: only those runs are read again and
   * assembled. A list never read is built whole, as `read` does. `removed` and `read` hold what any re-read found
   * since the last update, a page read's included, so a read between a change and its update loses nothing.
   */
  update(keys: string[], phases: PhaseTimes): Promise<{ rows: RunSummary[]; removed: string[]; read: string[] }> {
    const next = this.tail.then(async () => {
      await phases.time('wait log', () => this.waitLog.settled());
      const table = await phases.time('eta table', () => this.etaSummary.table());
      const building = !this.built;
      await this.refresh(phases);
      const read = building ? [...this.kept.keys()] : [...this.moved];
      const removed = [...this.gone];
      const wanted = new Set<string>();
      for (const key of [...keys, ...read]) {
        const entry = this.kept.get(key);
        if (!entry) continue;
        wanted.add(key);
        const parent = this.parentOf(entry.run);
        if (parent) wanted.add(parent.run.key);
      }
      const entries = [...wanted].map((key) => this.kept.get(key) as KeptRun);
      const rows = await phases.time('assemble', () => Promise.resolve(this.rowsOf(entries, table)));
      this.moved.clear();
      this.gone.clear();
      return { rows, removed, read };
    });
    this.tail = next.catch(() => undefined);
    return next;
  }

  private async refresh(phases: PhaseTimes): Promise<void> {
    if (!this.built) {
      // Changes are heard from the first read on: that read builds every row, so nothing earlier matters.
      this.stop ??= this.live?.onChanged((key) => this.dirty.add(key));
      this.dirty.clear();
      const everyone = await phases.time('re-read', () => this.runs.listRuns());
      this.kept.clear();
      this.keyOfId.clear();
      this.children.clear();
      await this.load(everyone, phases);
      this.built = true;
      return;
    }
    this.markMoved();
    const taken = [...this.dirty];
    this.dirty.clear();
    if (taken.length === 0) return;
    try {
      await this.reread(taken, phases);
    } catch (error) {
      for (const key of taken) this.dirty.add(key);
      throw error;
    }
  }

  /**
   * A run that can still run gains rows without a change of the run, so its cost is read again here. The cost of an ended run was read with the run, by the change that ended it.
   */
  private async refreshSpend(): Promise<void> {
    const open = [...this.kept.values()].filter((entry) => !runOver(entry.run));
    const sums = await this.calls.spendOfRuns(open.map((entry) => entry.run.key));
    for (const entry of open) entry.usd = sums.get(entry.run.key) ?? 0;
  }

  /** A run the pipeline now holds is not the run its state was read for. */
  private markMoved(): void {
    for (const [key, entry] of this.kept) {
      if (entry.claimed !== this.pipeline.claimed(key)) this.dirty.add(key);
    }
  }

  private async reread(keys: string[], phases: PhaseTimes): Promise<void> {
    const { found, fresh } = await phases.time('re-read', () => this.runsOf(keys));
    const foundKeys = new Set(found.map((run) => run.key));
    for (const key of keys) {
      if (!foundKeys.has(key) && this.kept.has(key)) {
        this.forget(key);
        this.moved.delete(key);
        this.gone.add(key);
      }
    }
    await this.load(fresh, phases);
    for (const run of fresh) {
      this.moved.add(run.key);
      this.gone.delete(run.key);
    }
  }

  /** The runs of these keys and the parents of those runs, now and as last kept. */
  private async runsOf(keys: string[]): Promise<{ found: RunEntity[]; fresh: RunEntity[] }> {
    const found = await this.runs.listRuns({ key: In(keys) });
    const foundKeys = new Set(found.map((run) => run.key));
    const parentIds = new Set<number>();
    for (const key of keys) {
      for (const run of [this.kept.get(key)?.run, found.find((row) => row.key === key)]) {
        if (typeof run?.parentRunId === 'number') parentIds.add(run.parentRunId);
      }
    }
    const parents = parentIds.size === 0 ? [] : await this.runs.listRuns({ id: In([...parentIds]) });
    return { found, fresh: [...found, ...parents.filter((run) => !foundKeys.has(run.key))] };
  }

  private index(runs: RunEntity[]): void {
    for (const run of runs) {
      this.keyOfId.set(run.id, run.key);
      if (typeof run.parentRunId === 'number') {
        const siblings = this.children.get(run.parentRunId) ?? new Map<string, RunEntity>();
        siblings.set(run.key, run);
        this.children.set(run.parentRunId, siblings);
      }
    }
  }

  /** Drops a run that is gone from the list and from both indexes. */
  private forget(key: string): void {
    const run = this.kept.get(key)?.run;
    if (!run) return;
    this.kept.delete(key);
    this.keyOfId.delete(run.id);
    if (typeof run.parentRunId === 'number') this.children.get(run.parentRunId)?.delete(key);
  }

  private childrenOf(run: RunEntity): RunEntity[] {
    return [...(this.children.get(run.id)?.values() ?? [])];
  }

  private parentOf(run: RunEntity): KeptRun | undefined {
    return typeof run.parentRunId === 'number' ? this.kept.get(this.keyOfId.get(run.parentRunId) ?? '') : undefined;
  }

  /** Reads what the database holds of these runs, with today's functions, and keeps it. A run that is done has its cost and time stored on its row. */
  private async load(runs: RunEntity[], phases: PhaseTimes): Promise<void> {
    if (runs.length === 0) return;
    this.index(runs);
    const childrenOf = new Map<number, RunEntity[]>();
    for (const run of runs) {
      const children = this.childrenOf(run);
      if (children.length > 0) childrenOf.set(run.id, children);
    }
    const claimed = new Map(runs.map((run) => [run.key, this.pipeline.claimed(run.key)]));
    const { plans, requirements } = await phases.time('documents', async () => ({
      plans: await listPlans(this.documents, runs, childrenOf),
      requirements: await requirementBodies(this.documents, runs),
    }));
    const stored = await phases.time('figures', () => this.figures.of(runs));
    const open = runs.filter((run) => !stored.has(run.key));
    const { durations, states, labels } = await phases.time('states', async () => ({
      durations:
        open.length === 0 ? new Map<number, number>() : await this.runs.durationByRun(open.map((run) => run.id)),
      states: await ownStates({ commands: this.commands }, runs, (key) => claimed.get(key) ?? false),
      labels: await this.backlogs.labelsFor(runs.map((run) => run.key)),
    }));
    const unended = runs.filter((run) => run.status !== 'done').map((run) => run.id);
    const { waits, relaunches } = await phases.time('waits', async () => ({
      waits: await this.waitLog.waitsOf(unended),
      relaunches: await relaunchSteps(this.flows, this.visits, unended),
    }));
    const costs = await phases.time('spend', () => this.calls.spendOfRuns(open.map((run) => run.key)));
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
  private rowsOf(entries: KeptRun[], table: EtaTable): RunSummary[] {
    const sorted = [...entries].sort((a, b) => newestFirst(a.run, b.run));
    const runs = sorted.map((entry) => entry.run);
    const childrenOf = new Map<number, RunEntity[]>();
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
    const usdOf = (run: RunEntity): number => this.kept.get(run.key)?.usd ?? 0;
    const states = listStates(runs, { keys, childrenOf, plans }, owns);
    return sorted.map((entry) => {
      const { run, durationMs, requirements, label } = entry;
      const children = childrenOf.get(run.id) ?? [];
      const eta = this.etaOf(entry, children, table);
      return {
        key: run.key,
        name: runName(run.key, run.prompt),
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
        ...epicTotal(run, children, usdOf, this.clock.now()),
        ...(eta ? { eta } : {}),
      };
    });
  }

  /** The estimate of a run, from the kept facts of the run and of its tasks' runs; `null` waits for a person. */
  private etaOf(entry: KeptRun, children: RunEntity[], table: EtaTable): RunEta | undefined {
    const lives = new Map<string, LiveRun>();
    for (const child of children) {
      const kept = this.kept.get(child.key);
      if (child.taskId && kept) lives.set(child.taskId, liveRunOf(child, kept.own, kept.waits, kept.relaunch));
    }
    const live = liveRunOf(entry.run, entry.own, entry.waits, entry.relaunch);
    return runViewEta(live, entry.plan, lives, table, this.config.env.SUBTASKS_PARALLEL, this.clock.now());
  }
}
