import { isDeepStrictEqual } from 'node:util';
import { Injectable, Optional, type OnModuleDestroy } from '@nestjs/common';
import { In } from 'typeorm';
import { Clock } from '../../../core/clock';
import type { RunsView, RunSummary } from '../../../contract/api';
import { PhaseTimes } from '../../../core/output/phase-times';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { CommandRepository } from '../../../history/commands/command.repository';
import { DocumentRepository } from '../../../history/documents/document.repository';
import type { ListedRun } from '../../../history/runs/reads/listed-runs';
import { RunRepository } from '../../../history/runs/run.repository';
import { runOver } from '../../../history/runs/reads/run-over';
import { LiveHub } from '../../../live/live.hub';
import type { LiveChange } from '../../../live/change';
import { backgroundWork } from '../../../core/runtime/background-work';
import { PipelineService } from '../../../pipeline/pipeline.service';
import { HeardRows } from './heard-rows';
import { ALL_PARTS, CLAIM_PARTS, parentPartsOf, partsOf, touchesParent, type RowPart } from './change-parts';
import { newestFirst } from './changes';
import { newestFirst as runsNewestFirst, RowAssembly } from './row-assembly';
import type { KeptRun } from './row-parts';

/**
 * The run list, kept in memory: one row of database facts per run, built on the first read. A change of a run
 * re-reads only that run's row and the parts of it the change feeds; a parent is put together again only when a
 * change of its subtask touches what its row shows. A read builds again only the rows that can have moved, those of
 * open runs and of runs a change named, and keeps the others as they are, so the list reads as a fresh build would.
 */
@Injectable()
export class RunListRows implements OnModuleDestroy {
  private readonly assembly: RowAssembly;
  /** The runs to read again since the last re-read, with the parts of each row the changes feed. */
  private readonly dirty = new Map<string, Set<RowPart>>();
  /** The runs whose change touches their parent's row. */
  private readonly touching = new Set<string>();
  /** The runs whose change feeds their parent's row parts, with those parts. */
  private readonly feeding = new Map<string, Set<RowPart>>();
  /** The parents a re-read found touched; only `update` reports and drains them. */
  private readonly touched = new Set<string>();
  /** Runs any re-read read again, a page read's included; only `update` reports and drains them. */
  private readonly moved = new Set<string>();
  /** Runs any re-read forgot; only `update` reports and drains them, so a page read cannot swallow a removal. */
  private readonly gone = new Set<string>();
  /** Runs a change, a claim move or a parent touch named since the last read; only `read` drains it. */
  private readonly named = new Set<string>();
  /** The rows as the last read or update left them, by key. */
  private readonly current = new Map<string, RunSummary>();
  /** The run rows the changes carried since the last re-read. */
  private readonly heard = new HeardRows();
  private built = false;
  private readonly work = backgroundWork.owner('RunListRows');
  private stop: (() => void) | undefined;

  constructor(
    private readonly runs: RunRepository,
    documents: DocumentRepository,
    commands: CommandRepository,
    backlogs: BacklogRepository,
    private readonly pipeline: PipelineService,
    private readonly clock: Clock,
    @Optional() private readonly live?: LiveHub,
  ) {
    this.assembly = new RowAssembly({
      runs,
      documents,
      commands,
      backlogs,
      pipeline,
      clock,
    });
  }

  async onModuleDestroy(): Promise<void> {
    this.stop?.();
    await this.work.close();
  }

  /** The list, built as a fresh read would. Reads run one after another. */
  read(): Promise<{ view: RunsView }> {
    return this.work.queue(async () => {
      const phases = new PhaseTimes(this.clock);
      await this.refresh(phases);
      const runs = this.rowsForRead();
      this.current.clear();
      for (const row of runs) this.current.set(row.key, row);
      this.named.clear();
      return { view: { runs } };
    });
  }

  /** The rows of every kept run, newest first: the rows that can have moved put together again, the others as they were. */
  private rowsForRead(): RunSummary[] {
    const entries = [...this.assembly.kept.values()].sort((a, b) => runsNewestFirst(a.run, b.run));
    const again = this.assembledAgain(entries);
    const fresh = new Map(
      this.assembly.rowsOf(entries.filter((entry) => again.has(entry.run.key))).map((row) => [row.key, row]),
    );
    return entries.flatMap((entry) => fresh.get(entry.run.key) ?? this.current.get(entry.run.key) ?? []);
  }

  /**
   * The keys of the runs whose rows are put together again: (1) a run that is not over, has no row yet or was named
   * since the last read; (2) the parent of a run that is not over, because an epic's sum moves with the clock while a
   * child runs; (3) the parent and the children of a named run, because their rows read its plan and its state.
   */
  private assembledAgain(entries: KeptRun[]): Set<string> {
    const again = new Set<string>();
    const add = (entry: KeptRun | undefined): void => {
      if (entry) again.add(entry.run.key);
    };
    for (const entry of this.openEntries(entries)) add(entry);
    for (const entry of entries) {
      const { run } = entry;
      const named = this.named.has(run.key);
      if (named || !this.current.has(run.key)) add(entry);
      if (!named) continue;
      add(this.assembly.parentOf(run));
      for (const child of this.assembly.childrenOf(run)) add(this.assembly.kept.get(child.key));
    }
    return again;
  }

  /** The kept entries of the runs that are not over and of their parents: the rows that move with the clock. */
  private openEntries(entries: Iterable<KeptRun>): Set<KeptRun> {
    const open = new Set<KeptRun>();
    for (const entry of entries) {
      if (runOver(entry.run)) continue;
      open.add(entry);
      const parent = this.assembly.parentOf(entry.run);
      if (parent) open.add(parent);
    }
    return open;
  }

  /**
   * The rows of the wanted entries, and of the open runs and their parents whose row moved since it was held, newest
   * first. A row that did not move stays the held object, and a row of an ended run is not put together again.
   */
  private assembledNow(wanted: Set<KeptRun>): RunSummary[] {
    const rows = this.assembly.rowsOf([...new Set([...wanted, ...this.openEntries(this.assembly.kept.values())])]);
    const named = new Set([...wanted].map((entry) => entry.run.key));
    return rows.filter((row) => named.has(row.key) || !isDeepStrictEqual(row, this.current.get(row.key)));
  }

  /** The rows as the last read or update left them, newest first, with no read; null before the list was built or while a change waits for a read. */
  latest(): RunSummary[] | null {
    return this.built && !this.waiting() ? [...this.current.values()].sort(newestFirst) : null;
  }

  /** A change the list has heard but not read: a publish with no socket connected leaves it waiting for the next read. */
  private waiting(): boolean {
    return this.dirty.size > 0 || this.touching.size > 0 || this.feeding.size > 0;
  }

  /**
   * The rows of the runs these changes name and of the runs that moved, with the parents they touch: only those runs are read again and
   * assembled, and the open runs and their epics are put together again with no read, those whose row moved with the clock
   * being returned. A list never read is built whole, as `read` does. `removed` and `read` hold what any re-read found
   * since the last update, a page read's included, so a read between a change and its update loses nothing.
   */
  update(
    changes: LiveChange[],
    phases: PhaseTimes,
  ): Promise<{ rows: RunSummary[]; removed: string[]; read: string[] }> {
    const keys = changes.map((change) => change.key);
    return this.work.queue(async () => {
      const building = !this.built;
      await this.refresh(phases);
      const read = building ? [...this.assembly.kept.keys()] : [...this.moved];
      const removed = [...this.gone];
      const wanted = new Set<string>();
      for (const key of [...keys, ...read, ...this.touched]) {
        if (this.assembly.kept.has(key)) wanted.add(key);
      }
      const entries = new Set([...wanted].map((key) => this.assembly.kept.get(key) as KeptRun));
      const rows = await phases.time('assemble', () => Promise.resolve(this.assembledNow(entries)));
      for (const key of removed) this.current.delete(key);
      for (const row of rows) this.current.set(row.key, row);
      this.moved.clear();
      this.touched.clear();
      this.gone.clear();
      return { rows, removed, read };
    });
  }

  /** Hears the changes of runs, and a spend as the write of the run's cost, which re-reads its figures and touches its parent's row. */
  private listen(): (() => void) | undefined {
    const live = this.live;
    if (!live) return undefined;
    const stops = [
      live.onChanged((change) => this.mark(change)),
      live.onSpend((key) => this.mark({ kind: 'run', key, columns: ['spentUsd'] })),
    ];
    return () => stops.forEach((stop) => stop());
  }

  private async refresh(phases: PhaseTimes): Promise<void> {
    if (!this.built) {
      // Changes are heard from the first read on: that read builds every row, so nothing earlier matters.
      this.stop ??= this.listen();
      this.dirty.clear();
      this.touching.clear();
      this.feeding.clear();
      const everyone = await phases.time('re-read', () => this.runs.listedRuns());
      this.assembly.clear();
      await this.assembly.load(everyone, phases);
      this.built = true;
      return;
    }
    this.markMoved();
    const taken = new Map(this.dirty);
    const touching = new Set(this.touching);
    const feeding = new Map(this.feeding);
    this.dirty.clear();
    this.touching.clear();
    this.feeding.clear();
    if (taken.size === 0) return;
    try {
      await this.reread(taken, touching, feeding, phases);
    } catch (error) {
      for (const [key, parts] of taken) {
        this.heard.missed(key);
        this.add(key, parts);
      }
      for (const key of touching) this.touching.add(key);
      for (const [key, parts] of feeding) this.feeding.set(key, parts);
      throw error;
    }
  }

  /** The change says which parts of the row to read again, and whether its parent's row is touched. */
  private mark(change: LiveChange): void {
    this.heard.hear(change);
    const parts = partsOf(change);
    if (parts.length > 0) this.add(change.key, parts);
    if (touchesParent(change)) this.touching.add(change.key);
    const parentParts = parentPartsOf(change);
    if (parentParts.length > 0) {
      this.feeding.set(change.key, new Set([...(this.feeding.get(change.key) ?? []), ...parentParts]));
    }
  }

  private add(key: string, parts: Iterable<RowPart>): void {
    const held = this.dirty.get(key) ?? new Set<RowPart>();
    for (const part of parts) held.add(part);
    this.dirty.set(key, held);
  }

  /** A run the pipeline now holds is not the run its state was read for, nor is what its parent shows of it. */
  private markMoved(): void {
    for (const [key, entry] of this.assembly.kept) {
      if (entry.claimed === this.pipeline.claimed(key)) continue;
      this.heard.missed(key);
      this.add(key, CLAIM_PARTS);
      this.touching.add(key);
    }
  }

  private async reread(
    taken: Map<string, Set<RowPart>>,
    touching: Set<string>,
    feeding: Map<string, Set<RowPart>>,
    phases: PhaseTimes,
  ): Promise<void> {
    const keys = [...taken.keys()];
    const { heard, unread } = this.heard.take(keys, (key) => this.assembly.kept.get(key)?.run);
    const read = unread.length > 0 ? await phases.time('re-read', () => this.runs.listedRuns({ key: In(unread) })) : [];
    const found = [...heard, ...read].sort(runsNewestFirst);
    const foundKeys = new Set(found.map((run) => run.key));
    for (const key of keys) {
      if (foundKeys.has(key) || !this.assembly.kept.has(key)) continue;
      this.touchParentOf(this.assembly.kept.get(key)?.run);
      this.assembly.forget(key);
      this.moved.delete(key);
      this.gone.add(key);
    }
    for (const [parts, runs] of this.groupedByParts(found, taken)) {
      const moving = runs.filter((run) => touching.has(run.key) || !this.assembly.kept.has(run.key));
      for (const run of moving) this.touchParentOf(this.assembly.kept.get(run.key)?.run);
      await this.assembly.refresh(runs, parts, phases);
      for (const run of moving) this.touchParentOf(run);
      for (const run of runs) {
        this.moved.add(run.key);
        this.named.add(run.key);
        this.gone.delete(run.key);
      }
    }
    await this.refreshParents(found, feeding, phases);
  }

  /**
   * The parent of each run whose change feeds its parent's row reads those parts again, once every run is kept and indexed.
   * A parent is refreshed once with all the parts its subtasks fed. One that this re-read already has is taken from `runs`; the others are read together.
   */
  private async refreshParents(
    runs: ListedRun[],
    feeding: Map<string, Set<RowPart>>,
    phases: PhaseTimes,
  ): Promise<void> {
    const fed = new Map<string, Set<RowPart>>();
    for (const run of runs) {
      const parts = feeding.get(run.key);
      const parent = parts ? this.assembly.parentOf(run) : undefined;
      if (parts && parent) fed.set(parent.run.key, new Set([...(fed.get(parent.run.key) ?? []), ...parts]));
    }
    const read = new Map(runs.map((run) => [run.key, run]));
    const unread = [...fed.keys()].filter((key) => !read.has(key));
    // The parent's own row holds the epic's kept totals, so it is read again rather than taken as it was kept.
    const rows = unread.length > 0 ? await phases.time('re-read', () => this.runs.listedRuns({ key: In(unread) })) : [];
    for (const row of [...rows, ...[...fed.keys()].flatMap((key) => read.get(key) ?? [])]) {
      await this.assembly.refresh([row], fed.get(row.key) as Set<RowPart>, phases);
      this.moved.add(row.key);
      this.named.add(row.key);
    }
  }

  /** The parent of a subtask run, when the list keeps it, is put together again by the next update. */
  private touchParentOf(run: ListedRun | undefined): void {
    const parent = run ? this.assembly.parentOf(run) : undefined;
    if (!parent) return;
    this.touched.add(parent.run.key);
    this.named.add(parent.run.key);
  }

  /** The runs that are read for the same parts go through the assembly together. A run not kept yet takes every part. */
  private groupedByParts(found: ListedRun[], taken: Map<string, Set<RowPart>>): Array<[Set<RowPart>, ListedRun[]]> {
    const groups = new Map<string, [Set<RowPart>, ListedRun[]]>();
    for (const run of found) {
      const parts = this.assembly.kept.has(run.key) ? new Set(taken.get(run.key)) : new Set(ALL_PARTS);
      // A run that can still run moves its cost and time with its row: both are columns of the row just read.
      if (!runOver(run)) parts.add('figures').add('duration');
      const id = [...parts].sort().join(',');
      const group = groups.get(id) ?? [parts, []];
      group[1].push(run);
      groups.set(id, group);
    }
    return [...groups.values()];
  }
}
