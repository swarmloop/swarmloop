import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { rows } from '../database/raw-query';
import { RunEntity } from '../entities';
import { mergedRunSql, plannedColumn, skippedRunSql } from '../run-state';

/**
 * The all-time sets, as common table expressions over the whole history. A planned run is in none. A task is a merged
 * run without subtasks, or a merged subtask of a run that is not planned; an epic is a merged run with subtasks, its
 * cost its own and all its subtasks'. A cost is the run's kept spent_usd, a return the run's kept returns, a time its
 * kept active_ms: no call, step or loop row is read. A backlog planner turn is in none. Every statement built on it answers with a fixed number of rows however many runs there are, except `timedUnits`:
 * it has a row per merged unit, for the times the units module works out.
 */
const SETS = `WITH top AS (
    SELECT run.id AS id, run.key AS key, run.title AS title, run.created_at AS "createdAt", run.done_at AS "doneAt",
      run.spent_usd AS usd, run.returns AS returns, run.active_ms AS "activeMs",
      CASE WHEN ${mergedRunSql('run')} THEN 1 ELSE 0 END AS merged, ${plannedColumn('run')}
    FROM runs run WHERE run.parent_run_id IS NULL
  ),
  counted AS (SELECT * FROM top WHERE planned = 0),
  sub AS (
    SELECT run.id AS id, run.parent_run_id AS "parentId", run.created_at AS "createdAt", run.done_at AS "doneAt",
      run.spent_usd AS usd, run.returns AS returns, run.active_ms AS "activeMs",
      CASE WHEN ${mergedRunSql('run')} THEN 1 ELSE 0 END AS merged,
      CASE WHEN ${skippedRunSql('run')} THEN 1 ELSE 0 END AS skipped
    FROM runs run WHERE run.parent_run_id IN (SELECT id FROM counted)
  ),
  member AS (
    SELECT id AS root, usd, returns FROM counted
    UNION ALL
    SELECT "parentId", usd, returns FROM sub
  ),
  family AS (SELECT root AS id, SUM(usd) AS usd, SUM(returns) AS returns FROM member GROUP BY root),
  inside AS (
    SELECT "parentId" AS id, SUM(CASE WHEN skipped = 0 THEN 1 ELSE 0 END) AS tasks FROM sub GROUP BY "parentId"
  ),
  task AS (
    SELECT id, "createdAt", "doneAt", usd, returns, "activeMs" FROM counted WHERE merged = 1 AND id NOT IN (SELECT "parentId" FROM sub)
    UNION ALL
    SELECT id, "createdAt", "doneAt", usd, returns, "activeMs" FROM sub WHERE merged = 1
  ),
  epic AS (
    SELECT counted.id AS id, counted.key AS key, counted.title AS title, counted."createdAt" AS "createdAt",
      counted."doneAt" AS "doneAt", inside.tasks AS tasks, family.usd AS usd, family.returns AS returns
    FROM counted JOIN inside ON inside.id = counted.id JOIN family ON family.id = counted.id
    WHERE counted.merged = 1
  )`;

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
  createdAt: string;
  doneAt: string | null;
  returns: number;
  usd: number;
}

/** The all-time figures of the epics and the tasks merged. Their times come from `timedUnits`. */
export interface EpicFactsRow {
  epicCount: number;
  taskCount: number;
  averageEpicUsd: number;
  averageTaskUsd: number;
  priciest: PriciestEpicRow | null;
}

/** The all-time facts of the Overview, in aggregate statements: each has a fixed number of rows however many runs there are. */
@Injectable()
export class FactsRepository {
  constructor(@InjectRepository(RunEntity) private readonly runs: Repository<RunEntity>) {}

  /** The keys of the runs done with a merged outcome, in key order: what the all-time figures were counted from. */
  async mergedKeys(): Promise<string[]> {
    const merged = await rows<{ key: string }>(
      this.runs.manager,
      `SELECT run.key AS key FROM runs run WHERE ${mergedRunSql('run')} ORDER BY run.key`,
    );
    return merged.map(({ key }) => key);
  }

  /** The tasks merged and those that merged on the first try: with no return of their own. */
  async firstTry(): Promise<FirstTryRow> {
    const [row] = await this.query<FirstTryRow>(
      `SELECT COUNT(*) AS merged, COALESCE(SUM(CASE WHEN returns = 0 THEN 1 ELSE 0 END), 0) AS "firstTry"
       FROM task`,
    );
    return row ? { merged: Number(row.merged), firstTry: Number(row.firstTry) } : { merged: 0, firstTry: 0 };
  }

  /** The average costs and the priciest epic. */
  async epics(): Promise<EpicFactsRow> {
    const [totals] = await this.query<Omit<EpicFactsRow, 'priciest'>>(
      `SELECT (SELECT COUNT(*) FROM epic) AS "epicCount",
         (SELECT COALESCE(AVG(usd), 0) FROM epic) AS "averageEpicUsd",
         (SELECT COUNT(*) FROM task) AS "taskCount",
         (SELECT COALESCE(AVG(usd), 0) FROM task) AS "averageTaskUsd"`,
    );
    const [priciest] = await this.query<PriciestEpicRow>(
      `SELECT key, COALESCE(NULLIF(title, ''), key) AS title, tasks, "createdAt", "doneAt", returns, usd
       FROM epic ORDER BY usd DESC, id LIMIT 1`,
    );
    return {
      epicCount: Number(totals?.epicCount),
      taskCount: Number(totals?.taskCount),
      averageEpicUsd: Number(totals?.averageEpicUsd),
      averageTaskUsd: Number(totals?.averageTaskUsd),
      priciest: priciest
        ? { ...priciest, tasks: Number(priciest.tasks), returns: Number(priciest.returns), usd: Number(priciest.usd) }
        : null,
    };
  }

  /** The id and active time of the tasks merged and the start and done time of the epics merged: what their times are worked out from. */
  async timedUnits(): Promise<{
    tasks: { id: number; activeMs: number }[];
    epics: { createdAt: string; doneAt: string | null }[];
  }> {
    const tasks = await this.query<{ id: number; activeMs: number }>('SELECT id, "activeMs" FROM task');
    const epics = await this.query<{ createdAt: string; doneAt: string | null }>(
      'SELECT "createdAt", "doneAt" FROM epic',
    );
    return {
      tasks: tasks.map((task) => ({ id: Number(task.id), activeMs: Number(task.activeMs) })),
      epics,
    };
  }

  private query<Row>(select: string): Promise<Row[]> {
    return rows<Row>(this.runs.manager, `${SETS} ${select}`);
  }
}
