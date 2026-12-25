import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';
import type { MilestoneStatus } from '../../contract/backlog/backlog';
import type { SubtaskStatus } from '../../contract/steps/subtask';
import { RunEntity } from '../runs/run.entity';
import { plannedColumn, taskStateColumn, type TaskStateRow } from '../run-state';
import { rows } from '../database/raw-query';
import { joinedText } from '../database/sql-dialect';
import type { StatsTaskRow } from '../stats/milestone-tasks';
import { MilestoneEntity } from './backlog.entities';
import { isStartedRun, statusOf } from './task-rows';
import { dependencySlugs } from './rows/task-reads';

/** A milestone as the list shows it. */
export interface MilestoneRow {
  id: number;
  backlogId: number;
  number: number;
  title: string;
  status: MilestoneStatus;
}

/** The columns of a task's run row that the list reads: its state, its place in the flow and its stored estimate, never its prompt. */
export type SummaryRun = TaskStateRow & Pick<RunEntity, 'id' | 'key' | 'ownerSince' | 'agentCalls' | 'eta'>;

/** A task of a milestone as the list reads it; its run is set once the run has started. */
export interface SummaryTask {
  milestoneId: number;
  slug: string;
  status: SubtaskStatus;
  depends: string[];
  run: SummaryRun | null;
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
        eta: true,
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

  /**
   * The runs that hold a task of a backlog (of these backlogs, or of every one), in a milestone or not, with the
   * milestone and its status and the columns of the run that tell the task's status. One statement, one row per run.
   * The slugs of the tasks a run depends on are read only for a task of an active milestone. `keys` leaves out every run
   * but those with these keys; a run with no backlog gives no row.
   */
  async taskRows(backlogIds?: readonly number[], keys?: readonly string[]): Promise<StatsTaskRow[]> {
    if (backlogIds?.length === 0 || keys?.length === 0) return [];
    const found = await rows<Omit<StatsTaskRow, 'taskState'> & { taskState: string }>(
      this.dataSource.manager,
      `SELECT run.id AS id, run.key AS key, run.task_id AS "taskId", run.backlog_id AS "backlogId",
         backlog.name AS "backlogName", run.milestone_id AS "milestoneId", milestone.number AS "milestoneNumber",
         milestone.title AS "milestoneTitle", milestone.status AS "milestoneStatus", run.created_at AS "createdAt",
         run.done_at AS "doneAt", ${plannedColumn('run')}, run.task_note AS "taskNote", run.position AS position,
         run.depends_refs AS "dependsRefs", ${taskStateColumn('run')} AS "taskState",
         CASE WHEN milestone.status = 'active' THEN (
           SELECT ${joinedText('depended.task_id', 31)} FROM run_dependencies link
           JOIN runs depended ON depended.id = link.depends_on_run_id WHERE link.run_id = run.id
         ) END AS "dependencySlugs"
       FROM runs run LEFT JOIN backlog_milestones milestone ON milestone.id = run.milestone_id
         LEFT JOIN backlogs backlog ON backlog.id = run.backlog_id
       WHERE run.backlog_id IS NOT NULL ${backlogIds ? 'AND run.backlog_id IN (:...backlogIds)' : ''}
         ${keys ? 'AND run.key IN (:...keys)' : ''} ORDER BY run.id`,
      { backlogIds: backlogIds ?? [], keys: keys ?? [] },
    );
    return found.map((row) => ({ ...row, taskState: JSON.parse(row.taskState) as StatsTaskRow['taskState'] }));
  }
}
