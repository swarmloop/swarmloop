import { Injectable, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource, EntityManager } from 'typeorm';
import { IsNull, Not } from 'typeorm';
import { AppConfig } from '../../config/env/env';
import { Clock } from '../../core/clock';
import type { BacklogEventKind, RunBacklog } from '../../contract/backlog/backlog';
import type { AcceptedMilestone } from '../../contract/views/overview/done';
import { RunEntity } from '../entities';
import { waitingRow } from '../runs/run-new-rows';
import { emptyChange, type BacklogChange } from '../../live/change';
import { LiveHub } from '../../live/live.hub';
import { rows } from '../database/raw-query';
import { BacklogEntity } from './backlog.entities';
import { purgeBacklog } from './rows/purge';
import * as reads from './record-reads';
import type { LastMerge, LatestMainEvent, MilestoneOfBacklog, TaskOwner } from './record-reads';
import * as decisionReads from './rows/decisions';
import type { DecisionSelection } from './rows/decisions';
import {
  freeKey,
  toBacklog,
  writersOn,
  type PlannedRun,
  type BacklogEventRecord,
  type BacklogMessageRecord,
  type BacklogTaskInput,
  type BacklogInput,
  type BacklogRecord,
  type BacklogTaskRecord,
  type BacklogTurnRecord,
  type BacklogWriters,
  type DecisionRecord,
  type Facts,
  type MilestoneRecord,
  type NoteLive,
  type RequirementRecord,
} from './writers';
import { passRuns, passTasks, taskRunOn, taskRunsOn, tasksOn, toTasks, type PassScope } from './rows/task-reads';
import type { ListedRun } from '../runs/reads/listed-runs';
import { transaction } from '../database/transaction';
import { TaskWriteLog, touching, type TaskWriteListener } from './task-writes';

export type { BacklogTaskRecord };

/** A backlog as stored, with its deletion mark: what the pass and a new name's check read, marked or not. */
interface StoredBacklog {
  record: BacklogRecord;
  deleting: boolean;
}

/** A stored backlog row with its mark, as the query with the mark selects it. */
function storedOf(row: BacklogEntity): StoredBacklog {
  const { deleting, ...fields } = row;
  return { record: toBacklog(fields as BacklogEntity), deleting };
}

/** Backlogs and what hangs on them. JSON columns are arrays and maps here and nowhere else. */
@Injectable()
export class BacklogRepository implements BacklogWriters {
  private readonly writers: BacklogWriters;
  private listener: TaskWriteListener | null = null;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly clock: Clock,
    private readonly config: AppConfig,
    @Optional() private readonly live?: LiveHub,
  ) {
    this.writers = this.writersOn(dataSource.manager);
  }

  /** The one listener that hears each task and decision write after it commits; a second call replaces the first. */
  registerListener(listener: TaskWriteListener): void {
    this.listener = listener;
  }

  /** The writers over a manager: a new task is inserted as the planned run that `waitingRow` makes. */
  private writersOn(manager: EntityManager): BacklogWriters {
    const plannedRun: PlannedRun = (key, startedBy) =>
      waitingRow(
        (row) => manager.getRepository(RunEntity).create(row),
        this.config,
        this.clock,
        key,
        null,
        startedBy,
        null,
      );
    return writersOn(manager, this.clock, plannedRun);
  }

  listBacklogs(): Promise<BacklogRecord[]> {
    return reads.listBacklogs(this.dataSource.manager);
  }

  findBacklog(name: string): Promise<BacklogRecord | null> {
    return reads.findBacklog(this.dataSource.manager, name);
  }

  /** Every backlog as stored, marked ones included, in id order, in one statement: the pass's read of the backlogs. */
  async storedBacklogs(): Promise<StoredBacklog[]> {
    return (await this.storedQuery().orderBy('backlog.id', 'ASC').getMany()).map(storedOf);
  }

  /** The backlog with this name as stored, marked or not, in one read by the name's index; null when none has it. */
  async storedBacklog(name: string): Promise<StoredBacklog | null> {
    const row = await this.storedQuery().where('backlog.name = :name', { name }).getOne();
    return row ? storedOf(row) : null;
  }

  private storedQuery() {
    return this.dataSource.manager.createQueryBuilder(BacklogEntity, 'backlog').addSelect('backlog.deleting');
  }

  /**
   * Marks the backlog as being deleted, in one update by its id. Once it is written, the reads hide the backlog and its
   * removal starts; the live side hears of it after the write, as an own change of the backlog.
   */
  async markDeleting(backlog: BacklogRecord): Promise<void> {
    await rows(this.dataSource.manager, 'UPDATE backlogs SET deleting = true WHERE id = :id', { id: backlog.id });
    this.live?.backlogChanged({ ...emptyChange(backlog.name), own: true });
  }

  /** The keys of the planner turns of a backlog, in one statement by its id: their folders are removed before its purge. */
  async turnKeys(backlogId: number): Promise<string[]> {
    const found = await rows<{ turnKey: string }>(
      this.dataSource.manager,
      'SELECT turn_key AS "turnKey" FROM backlog_turns WHERE backlog_id = :backlogId',
      { backlogId },
    );
    return found.map((row) => row.turnKey);
  }

  /**
   * Removes a marked backlog's rows and figures in one transaction, once its runs are gone, and tells the live side
   * after the commit, so every open page drops it. `chatKey` is the key of the backlog's planner chat.
   */
  async purge(backlog: BacklogRecord, chatKey: string): Promise<void> {
    await transaction(this.dataSource, (manager) => purgeBacklog(manager, backlog.id as number, chatKey));
    this.live?.backlogChanged({ ...emptyChange(backlog.name), own: true });
  }

  /** The backlogs with these ids in id order, in one statement. */
  backlogsOf(ids: readonly number[]): Promise<BacklogRecord[]> {
    return reads.backlogsOf(this.dataSource.manager, ids);
  }

  /** Whether the backlog exists and is not paused, as stored now: the read a step makes right before it changes something. */
  isOpen(id: number): Promise<boolean> {
    return reads.isOpen(this.dataSource.manager, id);
  }

  milestones(backlogId: number): Promise<MilestoneRecord[]> {
    return reads.milestones(this.dataSource.manager, backlogId);
  }

  /** The milestones of the backlogs in scope by backlog id, in one statement. */
  milestonesIn(scope: PassScope): Promise<Map<number, MilestoneRecord[]>> {
    return reads.milestonesIn(this.dataSource.manager, scope);
  }

  /** The requirements of the backlogs by backlog id, in one statement. */
  requirementsOf(backlogIds: readonly number[]): Promise<Map<number, RequirementRecord[]>> {
    return reads.requirementsOf(this.dataSource.manager, backlogIds);
  }

  requirements(backlogId: number): Promise<RequirementRecord[]> {
    return reads.requirements(this.dataSource.manager, backlogId);
  }

  /** The key a new task's run is added under: `base`, or `base--2` and on when a run holds it. */
  freeKey(base: string): Promise<string> {
    return freeKey(this.dataSource.manager, base);
  }

  /** The slugs of a backlog's tasks in plan order, with no task read. */
  taskSlugs(backlogId: number): Promise<string[]> {
    return reads.taskSlugs(this.dataSource.manager, backlogId);
  }

  /** The tasks of a backlog in plan order. */
  tasks(backlogId: number): Promise<BacklogTaskRecord[]> {
    return tasksOn(this.dataSource.manager, backlogId);
  }

  /**
   * The tasks of a backlog in plan order, with the run row of each started task by its run key, from the one read;
   * `only` narrows them to some slugs or some milestones; `withDependents` also answers, by run id, the runs that depend on them.
   */
  taskRuns(
    backlogId: number,
    only?: Parameters<typeof taskRunsOn>[2],
    withDependents?: boolean,
  ): ReturnType<typeof taskRunsOn> {
    return taskRunsOn(this.dataSource.manager, backlogId, only, withDependents);
  }

  /** One task of a backlog by its slug with its run row; null when the backlog holds none. */
  taskRun(backlogId: number, slug: string): Promise<{ task: BacklogTaskRecord; run: RunEntity } | null> {
    return taskRunOn(this.dataSource.manager, backlogId, slug);
  }

  /**
   * The tasks of the backlogs in scope in backlog and plan order with their dependencies, and their run rows, in two
   * statements. `openMilestones` are the ids of the milestones that are not accepted, whose settled tasks it reads too.
   */
  passTasks(
    scope: PassScope,
    openMilestones: readonly number[],
  ): Promise<{ tasks: BacklogTaskRecord[]; rows: RunEntity[] }> {
    return passTasks(this.dataSource.manager, scope, openMilestones);
  }

  /** The runs, as a list reads them, of the given task keys in the backlogs in scope and every part below them, in one statement. */
  passRuns(keys: readonly string[], scope: PassScope): Promise<ListedRun[]> {
    return passRuns(this.dataSource.manager, keys, scope);
  }

  /** The task whose started run has this key; a task whose run is still planned has no run key. */
  findTaskByRunKey(runKey: string): Promise<BacklogTaskRecord | null> {
    return reads.findTaskByRunKey(this.dataSource.manager, runKey);
  }

  /**
   * Makes a change to the run row of a task outside the task writers (its start, or the return of a start that failed),
   * then tells the listener what the task was and what it is, as it hears a task write.
   */
  async noting<T>(key: string, change: () => Promise<T>): Promise<T> {
    const before = await this.taskOfRow(key);
    const result = await change();
    const after = await this.taskOfRow(key);
    if (before && after && this.listener) await this.listener.taskSaved(before, after);
    return result;
  }

  /** The task a run row holds as stored now, planned or started; null for a run outside a backlog. */
  private async taskOfRow(key: string): Promise<BacklogTaskRecord | null> {
    const row = await this.dataSource.manager.findOne(RunEntity, { where: { key, backlogId: Not(IsNull()) } });
    return row ? (await toTasks(this.dataSource.manager, [row]))[0] : null;
  }

  /** The task a run belongs to: its own, else the one of its epic (the run it is a part of); null for a run outside a backlog. */
  findTaskOfRun(run: RunEntity): Promise<BacklogTaskRecord | null> {
    return reads.findTaskOfRun(this.dataSource.manager, run);
  }

  /** The read-only repository names of a run's backlog: a part has none, so its epic's row is the one found; [] for a run outside a backlog. */
  async readOnlyOfRun(run: { id: number; parentRunId: number | null }): Promise<string[]> {
    return (await this.readOnlyOfRuns([run])).get(run.id) ?? [];
  }

  /** The read-only repository names of each run's backlog, by run id, in one read: a run with no row of its own takes its epic's. */
  async readOnlyOfRuns(runs: { id: number; parentRunId: number | null }[]): Promise<Map<number, string[]>> {
    if (runs.length === 0) return new Map();
    const ids = [...new Set(runs.flatMap((run) => [run.id, run.parentRunId ?? run.id]))];
    const found = await rows<{ id: number; read_only: string }>(
      this.dataSource.manager,
      `SELECT runs.id, backlog.read_only FROM runs
       JOIN backlogs backlog ON backlog.id = runs.backlog_id
       WHERE runs.id = ANY(:ids)`,
      { ids },
    );
    const byRun = new Map(found.map((row) => [row.id, JSON.parse(row.read_only) as string[]]));
    return new Map(
      runs.map((run) => [
        run.id,
        byRun.get(run.id) ?? (run.parentRunId === null ? undefined : byRun.get(run.parentRunId)) ?? [],
      ]),
    );
  }

  /** For each run key, the backlog task run it belongs to: its own, or its epic's, with its backlog, slug and milestone; keys of no task are left out. */
  taskOwnersOf(runKeys: string[]): Promise<Map<string, TaskOwner>> {
    return reads.taskOwnersOf(this.dataSource.manager, runKeys);
  }

  /** The backlog, milestone and task slug of each run key that a task holds; other keys are left out. */
  labelsFor(runKeys: string[]): Promise<Map<string, RunBacklog>> {
    return reads.labelsFor(this.dataSource.manager, runKeys);
  }

  /** The accepted milestones of every backlog with the keys of the started runs of their tasks in plan order. */
  acceptedMilestoneRuns(): Promise<AcceptedMilestone[]> {
    return reads.acceptedMilestoneRuns(this.dataSource.manager);
  }

  decisions(backlogId: number): Promise<DecisionRecord[]> {
    return decisionReads.decisions(this.dataSource.manager, backlogId);
  }

  /** The decisions from the one with this id on, oldest first. */
  decisionTail(backlogId: number, firstDecisionId: number): Promise<DecisionRecord[]> {
    return decisionReads.decisionTail(this.dataSource.manager, backlogId, firstDecisionId);
  }

  /** The id of the newest decision of a backlog, of any line; null when it has none. */
  lastDecisionId(backlogId: number): Promise<number | null> {
    return decisionReads.lastDecisionId(this.dataSource.manager, backlogId);
  }

  /** The lines with these ids, ended ones included, oldest first. */
  decisionsByIds(backlogId: number, ids: number[]): Promise<DecisionRecord[]> {
    return decisionReads.decisionsByIds(this.dataSource.manager, backlogId, ids);
  }

  /** How many old lines of a backlog are still open, and the newest of them. */
  oldDecisionCount(backlogId: number): Promise<{ count: number; last: number | null }> {
    return decisionReads.oldDecisionCount(this.dataSource.manager, backlogId);
  }

  /** The old lines of a backlog that are still open, oldest first. */
  oldDecisions(backlogId: number): Promise<DecisionRecord[]> {
    return decisionReads.oldDecisions(this.dataSource.manager, backlogId);
  }

  /** The newest events first. */
  events(backlogId: number, limit: number): Promise<BacklogEventRecord[]> {
    return reads.events(this.dataSource.manager, backlogId, limit);
  }

  /** The newest change of a task's description, read over the whole backlog with no window; null when it never changed. */
  async lastDescriptionChange(backlogId: number, slug: string): Promise<BacklogEventRecord | null> {
    return (await this.lastDescriptionChanges(backlogId, [slug])).get(slug) ?? null;
  }

  /** The newest change of the description of each of these tasks, by slug, in one statement; a task that never changed is left out. */
  lastDescriptionChanges(backlogId: number, slugs: readonly string[]): Promise<Map<string, BacklogEventRecord>> {
    return reads.lastDescriptionChanges(this.dataSource.manager, backlogId, slugs);
  }

  /** Whether the backlog has an event with this key. */
  hasEvent(backlogId: number, key: string): Promise<boolean> {
    return reads.hasEvent(this.dataSource.manager, backlogId, key);
  }

  /** Which of the event keys each backlog has stored, by backlog id, in one statement. */
  knownEventKeys(pairs: readonly { backlogId: number; key: string }[]): Promise<Map<number, Set<string>>> {
    return reads.knownEventKeys(this.dataSource.manager, pairs);
  }

  /** The newest main event of each repository of each backlog, in one statement. */
  latestMainEvents(): Promise<LatestMainEvent[]> {
    return reads.latestMainEvents(this.dataSource.manager);
  }

  /** When the latest task of each backlog merged; a backlog with no merged task gives no entry. */
  lastMerges(): Promise<LastMerge[]> {
    return reads.lastMerges(this.dataSource.manager);
  }

  /** Every milestone of every backlog, ordered by backlog id and milestone number. */
  allMilestones(): Promise<MilestoneOfBacklog[]> {
    return reads.allMilestones(this.dataSource.manager);
  }

  saveBacklog(record: BacklogInput): Promise<BacklogRecord> {
    return this.writers.saveBacklog(record);
  }

  saveMilestone(record: MilestoneRecord): Promise<MilestoneRecord> {
    return this.writers.saveMilestone(record);
  }

  saveRequirement(record: RequirementRecord): Promise<RequirementRecord> {
    return this.writers.saveRequirement(record);
  }

  /** A task is several writes (its run, its flow, its dependencies): they are one transaction, one after another. */
  saveTask(record: BacklogTaskInput): Promise<BacklogTaskRecord> {
    return this.transaction((writers) => writers.saveTask(record));
  }

  addDecision(record: DecisionRecord): Promise<DecisionRecord> {
    return this.transaction((writers) => writers.addDecision(record));
  }

  /** Ends the open lines `which` selects, in one transaction; gives the lines it ended, oldest first. */
  endDecisions(backlogId: number, which: DecisionSelection, reason: string, at: string): Promise<DecisionRecord[]> {
    return this.transaction((writers) => writers.endDecisions(backlogId, which, reason, at));
  }

  deleteTask(id: number): Promise<void> {
    return this.deleteTasks([id]);
  }

  deleteTasks(ids: readonly number[]): Promise<void> {
    return this.transaction((writers) => writers.deleteTasks(ids));
  }

  deleteMilestone(id: number): Promise<{ backlogId: number; number: number } | null> {
    return this.transaction((writers) => writers.deleteMilestone(id));
  }

  claimMilestoneNumber(backlogId: number): Promise<number> {
    return this.writers.claimMilestoneNumber(backlogId);
  }

  claimTasks(claims: readonly { id: number; expectedRevision: number }[]): Promise<number[]> {
    return this.writers.claimTasks(claims);
  }

  holdTasks(claims: readonly { id: number; expectedRevision: number }[]): Promise<number[]> {
    return this.writers.holdTasks(claims);
  }

  tasksById(backlogId: number, ids: number[]): Promise<BacklogTaskRecord[]> {
    return this.writers.tasksById(backlogId, ids);
  }

  writeNote(row: RunEntity, note: string, live: NoteLive): Promise<boolean> {
    return this.transaction((writers) => writers.writeNote(row, note, live));
  }

  /** A stored key is looked up first and sends no insert; insertedOnce and the unique index still refuse a race. */
  async recordEvent(backlogId: number, key: string, kind: BacklogEventKind, facts: Facts): Promise<boolean> {
    if (await this.hasEvent(backlogId, key)) return false;
    return this.writers.recordEvent(backlogId, key, kind, facts);
  }

  addMessage(record: BacklogMessageRecord): Promise<boolean> {
    return this.writers.addMessage(record);
  }

  saveTurn(record: BacklogTurnRecord): Promise<BacklogTurnRecord> {
    return this.writers.saveTurn(record);
  }

  /**
   * Runs the work in one transaction; when it throws, nothing it wrote stays and no one is told. After the commit the
   * touched runs are announced, each backlog written to reports one change, and the listener hears each task and
   * decision write, one after another.
   */
  async transaction<T>(work: (writers: BacklogWriters) => Promise<T>): Promise<T> {
    return (await this.transactionChanges(work)).result;
  }

  /** The work of `transaction`, with the change of each backlog it wrote to, for the answer of a write. */
  async transactionChanges<T>(
    work: (writers: BacklogWriters) => Promise<T>,
  ): Promise<{ result: T; changes: BacklogChange[] }> {
    const log = new TaskWriteLog();
    const result = await transaction(this.dataSource, (manager) =>
      work(touching(this.writersOn(manager), manager, log)),
    );
    for (const key of log.touchedKeys) this.live?.changed({ kind: 'label', key });
    for (const change of log.changes) this.live?.backlogChanged(change);
    if (this.listener) await log.deliverTo(this.listener);
    return { result, changes: log.changes };
  }
}
