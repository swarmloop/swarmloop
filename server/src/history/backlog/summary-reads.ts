import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';
import type { MilestoneStatus } from '../../contract/backlog/backlog';
import type { SubtaskStatus } from '../../contract/steps/subtask';
import { rows as readRows } from '../database/raw-query';
import { RunEntity } from '../runs/run.entity';
import type { TaskStateRow } from '../run-state';
import { MilestoneEntity } from './backlog.entities';
import { isStartedRun, statusOf } from './task-rows';
import { dependencySlugs } from './writers';

/** A milestone as the list shows it. */
export interface MilestoneRow {
  id: number;
  backlogId: number;
  number: number;
  title: string;
  status: MilestoneStatus;
}

/** The columns of a task's run row that the list reads: its state, its place in the flow and its time, never its prompt. */
export type SummaryRun = TaskStateRow &
  Pick<RunEntity, 'id' | 'key' | 'ownerSince' | 'agentCalls' | 'parentRunId' | 'epicAt' | 'stepStartedAt'>;

/** A task of a milestone as the list reads it; its run is set once the run has started. */
export interface SummaryTask {
  milestoneId: number;
  slug: string;
  status: SubtaskStatus;
  depends: string[];
  run: SummaryRun | null;
}

/** One row of an aggregate grouped by backlog or milestone id. */
interface ByIdRow {
  id: number;
  usd: number | null;
}

/** The few aggregate reads behind the backlog list. None reads a task's prompt, a decision, an event or a requirement. */
@Injectable()
export class BacklogSummaryReads {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** The milestones of every backlog, or of the one with this id, in backlog and number order. */
  async milestones(backlogId?: number): Promise<MilestoneRow[]> {
    const rows = await this.dataSource.manager.find(MilestoneEntity, {
      select: { id: true, backlogId: true, number: true, title: true, status: true },
      ...(backlogId === undefined ? {} : { where: { backlogId } }),
      order: { backlogId: 'ASC', number: 'ASC' },
    });
    return rows.map((row) => ({ ...row, status: row.status as MilestoneStatus }));
  }

  /** The tasks of these milestones in task order, each with the run row once it has started. */
  async activeTasks(milestoneIds: readonly number[]): Promise<SummaryTask[]> {
    if (milestoneIds.length === 0) return [];
    const manager = this.dataSource.manager;
    const rows = await manager.find(RunEntity, {
      select: {
        id: true,
        key: true,
        taskId: true,
        milestoneId: true,
        status: true,
        taskStatus: true,
        state: true,
        stateReason: true,
        mergeOutcome: true,
        currentStep: true,
        ownerSince: true,
        agentCalls: true,
        parentRunId: true,
        epicAt: true,
        stepStartedAt: true,
        dependsRefs: true,
      },
      where: { milestoneId: In([...milestoneIds]) },
      order: { position: 'ASC', id: 'ASC' },
    });
    const slugs = await dependencySlugs(manager, rows);
    return rows.map((row) => ({
      milestoneId: row.milestoneId as number,
      slug: row.taskId as string,
      status: statusOf(row),
      depends: [...(slugs.get(row.id) ?? []), ...(JSON.parse(row.dependsRefs) as string[])],
      run: isStartedRun(row) ? row : null,
    }));
  }

  /** What the tasks of each milestone spent, their subtasks included, by milestone id. */
  async taskSpend(milestoneIds: readonly number[]): Promise<Map<number, number>> {
    if (milestoneIds.length === 0) return new Map();
    // Each run keeps its own spend: the task's run and its subtasks' runs, one indexed read each.
    const found = await readRows<ByIdRow>(
      this.dataSource,
      `SELECT spend.id AS id, SUM(spend.usd) AS usd FROM (
         SELECT task.milestone_id AS id, task.spent_usd AS usd FROM runs task
         WHERE task.milestone_id IN (:...milestoneIds)
         UNION ALL
         SELECT task.milestone_id AS id, child.spent_usd AS usd FROM runs task
         JOIN runs child ON child.parent_run_id = task.id
         WHERE task.milestone_id IN (:...milestoneIds)
       ) AS spend GROUP BY spend.id`,
      { milestoneIds: [...milestoneIds] },
    );
    return new Map(found.map((row) => [row.id, Number(row.usd) || 0]));
  }

  /** When each backlog, or the one with this id, last changed: the newest of its tasks' runs, its milestones and the backlog itself, by backlog id. */
  async changedAt(backlogId?: number): Promise<Map<number, string>> {
    const found = await readRows<{ id: number; at: string }>(
      this.dataSource,
      `SELECT newest.id AS id, CASE
           WHEN newest.created >= newest.run_at AND newest.created >= newest.milestone_at THEN newest.created
           WHEN newest.run_at >= newest.milestone_at THEN newest.run_at
           ELSE newest.milestone_at END AS at
       FROM (
         SELECT backlog.id AS id, backlog.created_at AS created,
           COALESCE((SELECT MAX(run.updated_at) FROM runs run WHERE run.backlog_id = backlog.id), '') AS run_at,
           COALESCE((SELECT MAX(milestone.created_at) FROM backlog_milestones milestone
                     WHERE milestone.backlog_id = backlog.id), '') AS milestone_at
         FROM backlogs backlog${backlogId === undefined ? '' : ' WHERE backlog.id = :backlogId'}
       ) AS newest`,
      backlogId === undefined ? {} : { backlogId },
    );
    return new Map(found.map((row) => [row.id, row.at]));
  }

  /** When the newest message of each backlog's planner chat, or of the one with this id, was written, every kind and author, by backlog id. */
  async lastMessageAt(backlogId?: number): Promise<Map<number, string>> {
    const found = await readRows<{ id: number; at: string }>(
      this.dataSource,
      `SELECT backlog_id AS id, MAX(created_at) AS at FROM backlog_messages${
        backlogId === undefined ? '' : ' WHERE backlog_id = :backlogId'
      } GROUP BY backlog_id`,
      backlogId === undefined ? {} : { backlogId },
    );
    return new Map(found.map((row) => [row.id, row.at]));
  }
}
