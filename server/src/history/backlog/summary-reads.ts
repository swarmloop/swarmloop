import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { MilestoneStatus } from '../../contract/backlog/backlog';
import type { SubtaskStatus } from '../../contract/steps/subtask';
import type { RunEntity } from '../runs/run.entity';
import { plannedColumn, taskStateColumn, type TaskStateRow } from '../run-state';
import { rows } from '../database/raw-query';
import { joinedText } from '../database/sql-dialect';
import { activeRowsOf, statusAndDepends, type StatsTaskRow } from '../stats/milestone-tasks';
import { MilestoneEntity } from './backlog.entities';
import { isStartedRun } from './task-rows';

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

/**
 * The ids of the runs whose task is open or in an active milestone, which `keepsRow` tells apart: the open tasks by the
 * index of the open tasks, and the settled tasks of the active milestones by the index on the milestone. The read goes
 * over these and not over the settled tasks of the milestones that were accepted. `backlogIds` limits both parts to these backlogs.
 */
function keptRunIds(limited: boolean): string {
  const backlogs = limited ? 'AND run.backlog_id IN (:...backlogIds)' : '';
  return `SELECT run.id FROM runs run WHERE run.backlog_id IS NOT NULL ${backlogs}
         AND (run.task_status IS NULL OR run.task_status NOT IN ('merged', 'skipped'))
       UNION ALL SELECT run.id FROM runs run JOIN backlog_milestones milestone ON milestone.id = run.milestone_id
         WHERE milestone.status = 'active' AND run.backlog_id IS NOT NULL ${backlogs}
         AND run.task_status IN ('merged', 'skipped')`;
}

/** Whether a task row is one the reads keep: its task is open or in an active milestone. `taskRows` reads the same rows. */
export function keepsRow(row: Pick<StatsTaskRow, 'taskState' | 'milestoneStatus'>): boolean {
  const kept = row.taskState.taskStatus;
  return kept === null || (kept !== 'merged' && kept !== 'skipped') || row.milestoneStatus === 'active';
}

/**
 * The tasks of the active milestones of `rows` in task order (position, then id), each with its run once the run has
 * started: what the estimate reads of them, taken from the task rows already read and not from the runs again.
 */
export function activeTasksOf(rows: readonly StatsTaskRow[]): SummaryTask[] {
  return activeRowsOf(rows)
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.id - b.id)
    .map((row) => {
      const run: SummaryRun = {
        ...row.taskState,
        id: row.id,
        key: row.key,
        ownerSince: row.ownerSince,
        agentCalls: row.agentCalls ?? 0,
        eta: row.eta,
      };
      return {
        milestoneId: row.milestoneId,
        slug: row.taskId,
        ...statusAndDepends(row),
        run: isStartedRun(run) ? run : null,
      };
    });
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

  /**
   * The runs that hold a task of a backlog (of these backlogs, or of every one), in a milestone or not, with the
   * milestone and its status and the columns of the run that tell the task's status. One statement, one row per run.
   * The slugs of the tasks a run depends on, and its owner time, agent calls and estimate, are read only for a task of an active milestone. `keys` leaves out every run
   * but those with these keys; a run with no backlog gives no row. Without `keys` the merged and skipped tasks outside an
   * active milestone are left out too: the figures count them, they do not read them.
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
           SELECT ${joinedText('depended.task_id', 31)} FROM runs depended
           WHERE depended.id = ANY (ARRAY(SELECT link.depends_on_run_id FROM run_dependencies link WHERE link.run_id = run.id))
         ) END AS "dependencySlugs",
         CASE WHEN milestone.status = 'active' THEN run.owner_since END AS "ownerSince",
         CASE WHEN milestone.status = 'active' THEN run.agent_calls END AS "agentCalls",
         CASE WHEN milestone.status = 'active' THEN run.eta END AS "eta"
       FROM runs run
         LEFT JOIN backlog_milestones milestone ON milestone.id = run.milestone_id
         LEFT JOIN backlogs backlog ON backlog.id = run.backlog_id
       WHERE run.backlog_id IS NOT NULL ${backlogIds ? 'AND run.backlog_id IN (:...backlogIds)' : ''}
         ${keys ? 'AND run.key IN (:...keys)' : `AND run.id = ANY (ARRAY(${keptRunIds(backlogIds !== undefined)}))`} ORDER BY run.id`,
      { backlogIds: backlogIds ?? [], keys: keys ?? [] },
    );
    return found.map((row) => ({ ...row, taskState: JSON.parse(row.taskState) as StatsTaskRow['taskState'] }));
  }
}
