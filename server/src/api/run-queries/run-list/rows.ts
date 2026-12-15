import { Injectable, Optional, type OnModuleDestroy } from '@nestjs/common';
import { In } from 'typeorm';
import { AppConfig } from '../../../config/env/env';
import { Clock } from '../../../core/clock';
import type { RunsView, RunSummary } from '../../../contract/api';
import { PhaseTimes } from '../../../core/output/phase-times';
import { AgentCallRepository } from '../../../history/agent-calls/agent-call.repository';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { CommandRepository } from '../../../history/commands/command.repository';
import { DocumentRepository } from '../../../history/documents/document.repository';
import { FlowRepository } from '../../../history/documents/flow.repository';
import { FinalFiguresStore } from '../../../history/figures/final-figures.store';
import type { ListedRun } from '../../../history/runs/reads/listed-runs';
import { RunRepository } from '../../../history/runs/run.repository';
import { runOver } from '../../../history/runs/reads/run-over';
import { VisitRepository } from '../../../history/visits/visit.repository';
import { RunWaitLog } from '../../../history/waits/run-wait.log';
import { LiveHub } from '../../../live/live.hub';
import type { LiveChange } from '../../../live/change';
import { PipelineService } from '../../../pipeline/pipeline.service';
import { EtaSummary } from '../../../pipeline/eta-summary';
import { RowAssembly, type KeptRun } from './row-assembly';

/**
 * The run list, kept in memory: one row of database facts per run, built on the first read. A change of a run
 * re-reads only that run (and its parent, for a subtask); each read puts the rows together with the parts that
 * cross runs or move with time, so the list reads as a fresh build would.
 */
@Injectable()
export class RunListRows implements OnModuleDestroy {
  private readonly assembly: RowAssembly;
  private readonly dirty = new Set<string>();
  /** Runs any re-read read again, a page read's included; only `update` reports and drains them. */
  private readonly moved = new Set<string>();
  /** Runs any re-read forgot; only `update` reports and drains them, so a page read cannot swallow a removal. */
  private readonly gone = new Set<string>();
  private built = false;
  private tail: Promise<unknown> = Promise.resolve();
  private stop: (() => void) | undefined;

  constructor(
    private readonly runs: RunRepository,
    documents: DocumentRepository,
    commands: CommandRepository,
    backlogs: BacklogRepository,
    private readonly pipeline: PipelineService,
    private readonly clock: Clock,
    private readonly etaSummary: EtaSummary,
    private readonly waitLog: RunWaitLog,
    flows: FlowRepository,
    visits: VisitRepository,
    config: AppConfig,
    private readonly calls: AgentCallRepository,
    figures: FinalFiguresStore,
    @Optional() private readonly live?: LiveHub,
  ) {
    this.assembly = new RowAssembly({
      runs,
      documents,
      commands,
      backlogs,
      pipeline,
      clock,
      waitLog,
      flows,
      visits,
      config,
      calls,
      figures,
    });
  }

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
      return { view: { runs: this.assembly.rowsOf([...this.assembly.kept.values()], table) } };
    });
    this.tail = next.catch(() => undefined);
    return next;
  }

  /**
   * The rows of the runs these changes name and of the runs that moved, with their parents: only those runs are read again and
   * assembled. A list never read is built whole, as `read` does. `removed` and `read` hold what any re-read found
   * since the last update, a page read's included, so a read between a change and its update loses nothing.
   */
  update(
    changes: LiveChange[],
    phases: PhaseTimes,
  ): Promise<{ rows: RunSummary[]; removed: string[]; read: string[] }> {
    const keys = changes.map((change) => change.key);
    const next = this.tail.then(async () => {
      await phases.time('wait log', () => this.waitLog.settled());
      const table = await phases.time('eta table', () => this.etaSummary.table());
      const building = !this.built;
      await this.refresh(phases);
      const read = building ? [...this.assembly.kept.keys()] : [...this.moved];
      const removed = [...this.gone];
      const wanted = new Set<string>();
      for (const key of [...keys, ...read]) {
        const entry = this.assembly.kept.get(key);
        if (!entry) continue;
        wanted.add(key);
        const parent = this.assembly.parentOf(entry.run);
        if (parent) wanted.add(parent.run.key);
      }
      const entries = [...wanted].map((key) => this.assembly.kept.get(key) as KeptRun);
      const rows = await phases.time('assemble', () => Promise.resolve(this.assembly.rowsOf(entries, table)));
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
      this.stop ??= this.live?.onChanged((change) => this.dirty.add(change.key));
      this.dirty.clear();
      const everyone = await phases.time('re-read', () => this.runs.listedRuns());
      this.assembly.clear();
      await this.assembly.load(everyone, phases);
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
    const open = [...this.assembly.kept.values()].filter((entry) => !runOver(entry.run));
    const sums = await this.calls.spendOfRuns(open.map((entry) => entry.run.key));
    for (const entry of open) entry.usd = sums.get(entry.run.key) ?? 0;
  }

  /** A run the pipeline now holds is not the run its state was read for. */
  private markMoved(): void {
    for (const [key, entry] of this.assembly.kept) {
      if (entry.claimed !== this.pipeline.claimed(key)) this.dirty.add(key);
    }
  }

  private async reread(keys: string[], phases: PhaseTimes): Promise<void> {
    const { found, fresh } = await phases.time('re-read', () => this.runsOf(keys));
    const foundKeys = new Set(found.map((run) => run.key));
    for (const key of keys) {
      if (!foundKeys.has(key) && this.assembly.kept.has(key)) {
        this.assembly.forget(key);
        this.moved.delete(key);
        this.gone.add(key);
      }
    }
    await this.assembly.load(fresh, phases);
    for (const run of fresh) {
      this.moved.add(run.key);
      this.gone.delete(run.key);
    }
  }

  /** The runs of these keys and the parents of those runs, now and as last kept. */
  private async runsOf(keys: string[]): Promise<{ found: ListedRun[]; fresh: ListedRun[] }> {
    const found = await this.runs.listedRuns({ key: In(keys) });
    const foundKeys = new Set(found.map((run) => run.key));
    const parentIds = new Set<number>();
    for (const key of keys) {
      for (const run of [this.assembly.kept.get(key)?.run, found.find((row) => row.key === key)]) {
        if (typeof run?.parentRunId === 'number') parentIds.add(run.parentRunId);
      }
    }
    const parents = parentIds.size === 0 ? [] : await this.runs.listedRuns({ id: In([...parentIds]) });
    return { found, fresh: [...found, ...parents.filter((run) => !foundKeys.has(run.key))] };
  }
}
