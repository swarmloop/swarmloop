import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { RunEntity } from '../entities';
import { mergedRunSql, plannedColumn, skippedRunSql } from '../run-state';
import { placeholders } from '../database/sql-placeholders';
import { NON_RETURN_COUNTERS } from '../visits/loop-detail';

const MS_PER_DAY = 86_400_000;

/**
 * The all-time sets, as common table expressions over the whole history. A planned run is in none. A task is a merged
 * run without subtasks, or a merged subtask of a run that is not planned; an epic is a merged run with subtasks, its
 * cost its own and all its subtasks'. A cost is what the log rows linked to the run's visits cost, plus its pings; a
 * backlog planner turn is in none. A return is a loop row whose counter is not one of the watches or the stall.
 * Every statement built on it answers with a fixed number of rows however many runs there are.
 */
const SETS = `WITH top AS (
    SELECT run.id AS id, run.key AS key, run.title AS title, run.created_at AS createdAt, run.done_at AS doneAt,
      ${mergedRunSql('run')} AS merged, ${plannedColumn('run')}
    FROM runs run WHERE run.parent_run_id IS NULL
  ),
  counted AS (SELECT * FROM top WHERE planned = 0),
  sub AS (
    SELECT run.id AS id, run.parent_run_id AS parentId, run.created_at AS createdAt, run.done_at AS doneAt,
      ${mergedRunSql('run')} AS merged, ${skippedRunSql('run')} AS skipped
    FROM runs run WHERE run.parent_run_id IN (SELECT id FROM counted)
  ),
  own AS (
    SELECT step.run_id AS runId, call.own_usd AS usd
    FROM agent_exchanges call JOIN step_stats step ON step.id = call.step_stat_id WHERE call.step_stat_id > 0
    UNION ALL
    SELECT run.id, call.own_usd FROM agent_exchanges call JOIN runs run ON run.key = call.run_key WHERE call.kind = 'ping'
  ),
  cost AS (SELECT runId, SUM(usd) AS usd FROM own GROUP BY runId),
  back AS (
    SELECT run_id AS runId, COUNT(*) AS returns FROM loop_events
    WHERE counter NOT IN (${placeholders([...NON_RETURN_COUNTERS])}) GROUP BY run_id
  ),
  member AS (SELECT id AS root, id AS member FROM counted UNION ALL SELECT parentId, id FROM sub),
  family AS (
    SELECT member.root AS id, SUM(COALESCE(cost.usd, 0)) AS usd, SUM(COALESCE(back.returns, 0)) AS returns
    FROM member LEFT JOIN cost ON cost.runId = member.member LEFT JOIN back ON back.runId = member.member
    GROUP BY member.root
  ),
  inside AS (
    SELECT parentId AS id, SUM(CASE WHEN skipped = 0 THEN 1 ELSE 0 END) AS tasks FROM sub GROUP BY parentId
  ),
  task AS (
    SELECT id, createdAt, doneAt FROM counted WHERE merged = 1 AND id NOT IN (SELECT parentId FROM sub)
    UNION ALL
    SELECT id, createdAt, doneAt FROM sub WHERE merged = 1
  ),
  epic AS (
    SELECT counted.id AS id, counted.key AS key, counted.title AS title, counted.createdAt AS createdAt,
      counted.doneAt AS doneAt, inside.tasks AS tasks, family.usd AS usd, family.returns AS returns
    FROM counted JOIN inside ON inside.id = counted.id JOIN family ON family.id = counted.id
    WHERE counted.merged = 1
  )`;

const PARAMS = [...NON_RETURN_COUNTERS];

const MS_OF = (kind: 'epic' | 'task'): string =>
  `SELECT ROUND((julianday(doneAt) - julianday(createdAt)) * ${MS_PER_DAY}) AS ms FROM ${kind} WHERE doneAt IS NOT NULL`;

/** The tasks merged, and how many merged with no return, over all time. */
export interface FirstTryRow {
  merged: number;
  firstTry: number;
}

/** The priciest epic of all time. */
export interface PriciestEpicRow {
  key: string;
  title: string;
  tasks: number;
  hours: number;
  returns: number;
  usd: number;
}

/** The all-time figures of the epics and the tasks merged. A median time is null with no run that has a done time. */
export interface EpicFactsRow {
  epicCount: number;
  taskCount: number;
  averageEpicUsd: number;
  averageTaskUsd: number;
  medianEpicMs: number | null;
  medianTaskMs: number | null;
  priciest: PriciestEpicRow | null;
}

interface Totals {
  epicCount: number;
  epicTimed: number;
  taskCount: number;
  taskTimed: number;
  averageEpicUsd: number;
  averageTaskUsd: number;
}

/** The all-time facts of the Overview, in aggregate statements: each has a fixed number of rows however many runs there are. */
@Injectable()
export class FactsRepository {
  constructor(@InjectRepository(RunEntity) private readonly runs: Repository<RunEntity>) {}

  /** The keys of the runs done with a merged outcome, in key order: what the all-time figures were counted from. */
  async mergedKeys(): Promise<string[]> {
    const rows: { key: string }[] = await this.runs.manager.query(
      `SELECT run.key AS key FROM runs run WHERE ${mergedRunSql('run')} ORDER BY run.key`,
    );
    return rows.map(({ key }) => key);
  }

  /** The tasks merged and those that merged on the first try: with no return of their own. */
  async firstTry(): Promise<FirstTryRow> {
    const [row] = await this.query<FirstTryRow>(
      `SELECT COUNT(*) AS merged, COALESCE(SUM(CASE WHEN COALESCE(back.returns, 0) = 0 THEN 1 ELSE 0 END), 0) AS firstTry
       FROM task LEFT JOIN back ON back.runId = task.id`,
    );
    return row ?? { merged: 0, firstTry: 0 };
  }

  /** The average costs, the median times and the priciest epic. */
  async epics(): Promise<EpicFactsRow> {
    const [totals] = await this.query<Totals>(
      `SELECT (SELECT COUNT(*) FROM epic) AS epicCount,
         (SELECT COUNT(*) FROM epic WHERE doneAt IS NOT NULL) AS epicTimed,
         (SELECT COALESCE(AVG(usd), 0) FROM epic) AS averageEpicUsd,
         (SELECT COUNT(*) FROM task) AS taskCount,
         (SELECT COUNT(*) FROM task WHERE doneAt IS NOT NULL) AS taskTimed,
         (SELECT COALESCE(AVG(COALESCE(cost.usd, 0)), 0) FROM task LEFT JOIN cost ON cost.runId = task.id) AS averageTaskUsd`,
    );
    const [priciest] = await this.query<PriciestEpicRow>(
      `SELECT key, COALESCE(NULLIF(title, ''), key) AS title, tasks,
         (julianday(doneAt) - julianday(createdAt)) * 24 AS hours, returns, usd
       FROM epic ORDER BY usd DESC, id LIMIT 1`,
    );
    const { epicTimed, taskTimed, ...figures } = totals;
    return {
      ...figures,
      medianEpicMs: await this.medianMs('epic', epicTimed),
      medianTaskMs: await this.medianMs('task', taskTimed),
      priciest: priciest ?? null,
    };
  }

  /** The median of the times of `count` runs: the middle row, or the mean of the two middle rows. */
  private async medianMs(kind: 'epic' | 'task', count: number): Promise<number | null> {
    if (count === 0) {
      return null;
    }
    const middle = await this.query<{ ms: number }>(
      `SELECT ms FROM (${MS_OF(kind)}) ORDER BY ms LIMIT ${2 - (count % 2)} OFFSET ${Math.floor((count - 1) / 2)}`,
    );
    return Math.round(middle.reduce((sum, { ms }) => sum + ms, 0) / middle.length);
  }

  private query<Row>(select: string): Promise<Row[]> {
    return this.runs.manager.query(`${SETS} ${select}`, PARAMS);
  }
}
