import { Injectable, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource, EntityManager } from 'typeorm';
import { Brackets, In, IsNull, Not } from 'typeorm';
import { AppConfig } from '../../config/env/env';
import { Clock } from '../../core/clock';
import type { BacklogEventKind, RunBacklog } from '../../contract/backlog/backlog';
import type { AcceptedMilestone } from '../../contract/views/overview/done';
import { RunEntity } from '../entities';
import { waitingRow } from '../runs/run-new-rows';
import {
  BacklogEntity,
  BacklogEventEntity,
  DecisionEntity,
  MilestoneEntity,
  RequirementEntity,
} from './backlog.entities';
import type { MilestoneStatus } from '../../contract/backlog/backlog';
import { LiveHub } from '../../live/live.hub';
import { mergedRunSql } from '../run-state';
import { isPlannedRun, isStartedRun } from './task-rows';
import {
  freeKey,
  taskRunOn,
  taskRunsOn,
  tasksOn,
  toTasks,
  toBacklog,
  toEvent,
  toMilestone,
  toRequirement,
  writersOn,
  type PlannedRun,
  type BacklogEventRecord,
  type BacklogMessageRecord,
  type BacklogTaskInput,
  type BacklogRecord,
  type BacklogTaskRecord,
  type BacklogTurnRecord,
  type BacklogWriters,
  type DecisionRecord,
  type Facts,
  type MilestoneRecord,
  type RequirementRecord,
} from './writers';
import { transaction } from '../database/transaction';
import { TaskWriteLog, touching, type TaskWriteListener } from './task-writes';

export type { BacklogTaskRecord };

/** A milestone with the backlog it belongs to, as `allMilestones` reads it. */
export interface MilestoneOfBacklog {
  backlogName: string;
  backlogId: number;
  id: number;
  number: number;
  title: string;
  goal: string;
  status: MilestoneStatus;
}

/** The newest main event of a repository in a backlog, as `latestMainEvents` reads it. */
export interface LatestMainEvent {
  backlogId: number;
  repository: string;
  kind: 'main-red' | 'main-green';
}

/** When a backlog's latest task merged, as `lastMerges` reads it. */
export interface LastMerge {
  backlogId: number;
  doneAt: string;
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

  async listBacklogs(): Promise<BacklogRecord[]> {
    return (await this.dataSource.manager.find(BacklogEntity, { order: { id: 'ASC' } })).map(toBacklog);
  }

  async findBacklog(name: string): Promise<BacklogRecord | null> {
    const row = await this.dataSource.manager.findOne(BacklogEntity, { where: { name } });
    return row ? toBacklog(row) : null;
  }

  /** Whether the backlog exists and is not paused, as stored now: the read a step makes right before it changes something. */
  async isOpen(id: number): Promise<boolean> {
    const row = await this.dataSource.manager.findOne(BacklogEntity, { where: { id } });
    return row !== null && !row.paused;
  }

  async milestones(backlogId: number): Promise<MilestoneRecord[]> {
    const rows = await this.dataSource.manager.find(MilestoneEntity, {
      where: { backlogId },
      order: { number: 'ASC' },
    });
    return rows.map(toMilestone);
  }

  async requirements(backlogId: number): Promise<RequirementRecord[]> {
    const milestones = await this.milestones(backlogId);
    if (milestones.length === 0) return [];
    const rows = await this.dataSource.manager.find(RequirementEntity, {
      where: { milestoneId: In(milestones.map((milestone) => milestone.id as number)) },
      order: { id: 'ASC' },
    });
    return rows.map(toRequirement);
  }

  /** The key a new task's run is added under: `base`, or `base--2` and on when a run holds it. */
  freeKey(base: string): Promise<string> {
    return freeKey(this.dataSource.manager, base);
  }

  /** The tasks of a backlog in plan order. */
  tasks(backlogId: number): Promise<BacklogTaskRecord[]> {
    return tasksOn(this.dataSource.manager, backlogId);
  }

  /** The tasks of a backlog in plan order, with the run row of each started task by its run key, from the one read. */
  taskRuns(backlogId: number): Promise<{ tasks: BacklogTaskRecord[]; runs: Map<string, RunEntity> }> {
    return taskRunsOn(this.dataSource.manager, backlogId);
  }

  /** One task of a backlog by its slug with its run row; null when the backlog holds none. */
  taskRun(backlogId: number, slug: string): Promise<{ task: BacklogTaskRecord; run: RunEntity } | null> {
    return taskRunOn(this.dataSource.manager, backlogId, slug);
  }

  /** The task whose started run has this key; a task whose run is still planned has no run key. */
  async findTaskByRunKey(runKey: string): Promise<BacklogTaskRecord | null> {
    const row = await this.dataSource.manager.findOne(RunEntity, { where: { key: runKey, backlogId: Not(IsNull()) } });
    if (!row || isPlannedRun(row)) return null;
    return (await toTasks(this.dataSource.manager, [row]))[0];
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
  async findTaskOfRun(run: RunEntity): Promise<BacklogTaskRecord | null> {
    const own = await this.findTaskByRunKey(run.key);
    if (own || run.parentRunId === null) return own;
    const epic = await this.dataSource.manager.findOne(RunEntity, { where: { id: run.parentRunId } });
    return epic ? this.findTaskByRunKey(epic.key) : null;
  }

  /** The backlog, milestone and task slug of each run key that a task holds; other keys are left out. */
  async labelsFor(runKeys: string[]): Promise<Map<string, RunBacklog>> {
    const labels = new Map<string, RunBacklog>();
    if (runKeys.length === 0) return labels;
    const manager = this.dataSource.manager;
    const runs = await manager.find(RunEntity, { where: { key: In(runKeys), backlogId: Not(IsNull()) } });
    const backlogs = new Map((await manager.find(BacklogEntity)).map((row) => [row.id, row.name]));
    const milestones = new Map((await manager.find(MilestoneEntity)).map((row) => [row.id, row.number]));
    for (const run of runs) {
      const name = backlogs.get(run.backlogId as number);
      if (name === undefined) continue;
      labels.set(run.key, {
        name,
        milestone: run.milestoneId === null ? null : (milestones.get(run.milestoneId) ?? null),
        task: run.taskId as string,
      });
    }
    return labels;
  }

  /**
   * The accepted milestones of every backlog, by backlog and number, with the keys of the started runs of their
   * tasks in plan order. It reads only the columns it uses: no milestone goal, no run prompt or JSON column.
   */
  async acceptedMilestoneRuns(): Promise<AcceptedMilestone[]> {
    const manager = this.dataSource.manager;
    const milestones = await manager.find(MilestoneEntity, {
      select: { id: true, backlogId: true, number: true, title: true },
      where: { status: 'accepted' },
      order: { backlogId: 'ASC', number: 'ASC' },
    });
    if (milestones.length === 0) return [];
    const backlogs = new Map(
      (await manager.find(BacklogEntity, { select: { id: true, name: true } })).map((row) => [row.id, row.name]),
    );
    const runs = await manager.find(RunEntity, {
      select: {
        milestoneId: true,
        key: true,
        status: true,
        taskStatus: true,
        state: true,
        stateReason: true,
        mergeOutcome: true,
        currentStep: true,
        ownerSince: true,
        agentCalls: true,
      },
      where: { milestoneId: In(milestones.map((milestone) => milestone.id)) },
      order: { position: 'ASC', id: 'ASC' },
    });
    return milestones.flatMap((milestone) => {
      const backlog = backlogs.get(milestone.backlogId);
      if (backlog === undefined) return [];
      const runKeys = runs.filter((run) => run.milestoneId === milestone.id && isStartedRun(run)).map((run) => run.key);
      return [{ backlog, number: milestone.number, title: milestone.title, runKeys }];
    });
  }

  async decisions(backlogId: number): Promise<DecisionRecord[]> {
    return this.dataSource.manager.find(DecisionEntity, { where: { backlogId }, order: { id: 'ASC' } });
  }

  /** The newest events first. */
  async events(backlogId: number, limit: number): Promise<BacklogEventRecord[]> {
    const rows = await this.dataSource.manager.find(BacklogEventEntity, {
      where: { backlogId },
      order: { id: 'DESC' },
      take: limit,
    });
    return rows.map(toEvent);
  }

  /** The newest change of a task's description, read over the whole backlog with no window; null when it never changed. */
  async lastDescriptionChange(backlogId: number, slug: string): Promise<BacklogEventRecord | null> {
    const row = await this.dataSource.manager
      .createQueryBuilder(BacklogEventEntity, 'event')
      .where('event.backlog_id = :backlogId', { backlogId })
      .andWhere("event.kind = 'action'")
      .andWhere("json_extract(event.facts, '$.action') = 'change task'")
      .andWhere("json_extract(event.facts, '$.task') = :slug", { slug })
      .andWhere("json_extract(event.facts, '$.before') IS NOT NULL")
      .orderBy('event.id', 'DESC')
      .getOne();
    return row === null ? null : toEvent(row);
  }

  /** Whether the backlog has an event with this key. */
  async hasEvent(backlogId: number, key: string): Promise<boolean> {
    return (await this.dataSource.manager.count(BacklogEventEntity, { where: { backlogId, eventKey: key } })) > 0;
  }

  /** The kind of the newest main event (`main-red` or `main-green`) of a repository in a backlog, or null when there is none. */
  async latestMainEvent(backlogId: number, repository: string): Promise<'main-red' | 'main-green' | null> {
    const escaped = repository.replace(/[\\%_]/g, (char) => `\\${char}`);
    const row = await this.dataSource.manager
      .createQueryBuilder(BacklogEventEntity, 'event')
      .where('event.backlog_id = :backlogId', { backlogId })
      .andWhere("event.event_key LIKE :pattern ESCAPE '\\'", { pattern: `main-%:${escaped}:%` })
      .orderBy('event.id', 'DESC')
      .getOne();
    return row === null ? null : (row.kind as 'main-red' | 'main-green');
  }

  /** The newest main event (`main-red` or `main-green`) of each repository of each backlog, in one statement. */
  latestMainEvents(): Promise<LatestMainEvent[]> {
    const repository = (alias: string): string => `json_extract(${alias}.facts, '$.repository')`;
    const main = (alias: string): string => `${alias}.kind IN ('main-red', 'main-green')`;
    return this.dataSource.manager.query(
      `SELECT event.backlog_id AS backlogId, ${repository('event')} AS repository, event.kind AS kind
         FROM backlog_events event
         WHERE ${main('event')} AND event.id = (
           SELECT MAX(later.id) FROM backlog_events later
           WHERE later.backlog_id = event.backlog_id AND ${main('later')}
             AND ${repository('later')} = ${repository('event')})
         ORDER BY event.backlog_id, event.id`,
    );
  }

  /**
   * When the latest task of each backlog merged, in one statement: its top-level runs that merged, in a milestone or
   * not, as the status a task shows tells it (the settled status it keeps, else its run's own outcome). A backlog with
   * no merged task gives no entry.
   */
  lastMerges(): Promise<LastMerge[]> {
    return this.dataSource.manager.query(
      `SELECT run.backlog_id AS backlogId, MAX(run.done_at) AS doneAt FROM runs run
         WHERE run.backlog_id IS NOT NULL AND run.parent_run_id IS NULL AND run.done_at IS NOT NULL
           AND CASE WHEN run.task_status IN ('merged', 'skipped') THEN run.task_status = 'merged'
             ELSE ${mergedRunSql('run')} END
         GROUP BY run.backlog_id ORDER BY run.backlog_id`,
    );
  }

  /** Every milestone of every backlog, in one statement, ordered by backlog id and milestone number. */
  allMilestones(): Promise<MilestoneOfBacklog[]> {
    return this.dataSource.manager.query(
      `SELECT backlog.name AS backlogName, backlog.id AS backlogId, milestone.id AS id, milestone.number AS number,
           milestone.title AS title, milestone.goal AS goal, milestone.status AS status
         FROM backlog_milestones milestone JOIN backlogs backlog ON backlog.id = milestone.backlog_id
         ORDER BY backlog.id, milestone.number`,
    );
  }

  /** Backlog tasks on the whole server that hold a place: their run, or a subtask of their run, is working. */
  heldPlaces(): Promise<number> {
    return this.dataSource.manager
      .createQueryBuilder(RunEntity, 'run')
      .where('run.backlogId IS NOT NULL')
      .andWhere(
        new Brackets((working) =>
          working
            .where('run.state = :working')
            .orWhere('EXISTS (SELECT 1 FROM runs sub WHERE sub.parent_run_id = run.id AND sub.state = :working)'),
        ),
        { working: 'working' },
      )
      .getCount();
  }

  saveBacklog(record: BacklogRecord): Promise<BacklogRecord> {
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

  deleteTask(id: number): Promise<void> {
    return this.transaction((writers) => writers.deleteTask(id));
  }

  claimTask(id: number, expectedRevision: number): Promise<boolean> {
    return this.writers.claimTask(id, expectedRevision);
  }

  recordEvent(backlogId: number, key: string, kind: BacklogEventKind, facts: Facts): Promise<boolean> {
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
   * touched runs are announced and the listener hears each task and decision write, one after another.
   */
  async transaction<T>(work: (writers: BacklogWriters) => Promise<T>): Promise<T> {
    const log = new TaskWriteLog();
    const result = await transaction(this.dataSource, (manager) =>
      work(touching(this.writersOn(manager), manager, log)),
    );
    for (const key of log.touchedKeys) this.live?.changed(key);
    if (this.listener) await log.deliverTo(this.listener);
    return result;
  }
}
