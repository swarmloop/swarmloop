import { mergedRunSql, plannedRunSql, skippedRunSql } from '../../run-state';

/** Milliseconds from a run's start to its done time, 0 when that is below 0; the one definition of an epic's time (`epicMs`). */
export const EPIC_MS = `GREATEST(0, ROUND(EXTRACT(EPOCH FROM (r.done_at::timestamptz - r.created_at::timestamptz)) * 1000))`;

/** A unit's spend in whole cents, rounded half up: what the median spend is of. */
export const CENTS = 'FLOOR(usd * 100 + 0.5)';

/** What a read of the units filters by: the runs done at `since` or later (named `:since`), or every one, and the runs left out. */
interface UnitScope {
  /** Only the top-level runs done at `:since` or later. */
  ranged: boolean;
  /** A run being taken back, named `:except`: it and its subtasks count for nothing. */
  except?: boolean;
  /** Only the runs of the milestones named `:...scopeMilestones`. */
  scoped?: boolean;
}

/**
 * The common table expressions `tops` and `unit_values`, which every read of the units goes over: the top-level runs
 * that are done and not planned, and the values of the tasks and the epics merged among them and their subtasks.
 * A task is a merged run with no subtasks or a merged subtask; an epic is a merged run with subtasks.
 * Columns: `kind` (task or epic), `milestone_id` (of the top-level run), `usd`, `ms` (a task's work, an epic's span),
 * `returns`, `of_epic` (a subtask) and `inside` (an epic's subtasks that were not skipped).
 */
export function unitValuesSql({ ranged, except = false, scoped = false }: UnitScope): string {
  const left = (alias: string): string =>
    except ? ` AND ${alias}.id <> :except AND ${alias}.parent_run_id IS DISTINCT FROM :except` : '';
  return `tops AS (
      SELECT top.id AS id, top.milestone_id AS milestone_id FROM runs top
      WHERE top.parent_run_id IS NULL AND NOT ${plannedRunSql('top')} AND top.done_at IS NOT NULL
        ${ranged ? 'AND top.done_at >= :since' : ''}${scoped ? ' AND top.milestone_id IN (:...scopeMilestones)' : ''}${left('top')}
    ), unit_values AS (
      SELECT 'task' AS kind, tops.milestone_id AS milestone_id, r.spent_usd AS usd, r.active_ms AS ms,
        r.returns AS returns, FALSE AS of_epic, 0 AS inside
      FROM tops JOIN runs r ON r.id = tops.id
      WHERE ${mergedRunSql('r')} AND NOT EXISTS (SELECT 1 FROM runs c WHERE c.parent_run_id = r.id${left('c')})
      UNION ALL
      SELECT 'task', tops.milestone_id, r.spent_usd, r.active_ms, r.returns, TRUE, 0
      FROM tops JOIN runs r ON r.parent_run_id = tops.id WHERE ${mergedRunSql('r')}${left('r')}
      UNION ALL
      SELECT 'epic', tops.milestone_id, r.spent_usd + r.subtasks_usd, ${EPIC_MS}, r.returns, FALSE,
        (SELECT COUNT(*) FROM runs c WHERE c.parent_run_id = r.id AND NOT ${skippedRunSql('c')}${left('c')})
      FROM tops JOIN runs r ON r.id = tops.id
      WHERE ${mergedRunSql('r')} AND EXISTS (SELECT 1 FROM runs c WHERE c.parent_run_id = r.id${left('c')})
    )`;
}

/** The exact median of `expression` over the rows of an aggregate; null with none. The one definition of a median in SQL. */
export function exactMedianSql(expression: string): string {
  return `PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY ${expression})`;
}

/**
 * The median of `expression` over one kind of `unit_values`, rounded to a whole number half up; null with none.
 * With `timed` only the values above 0 count, as only times above 0 do.
 */
export function medianSql(kind: 'task' | 'epic', expression: string, timed = false): string {
  return `(SELECT FLOOR(${exactMedianSql(expression)} + 0.5)
     FROM unit_values WHERE kind = '${kind}'${timed ? ' AND ms > 0' : ''})`;
}

/**
 * The common table expression `in_range`: the ids of the runs created or done at `:since` or later, and of the subtasks of
 * the top-level runs done then, each found by its own index. Without a range, every run.
 */
export function inRangeSql(ranged: boolean): string {
  if (!ranged) return 'in_range AS (SELECT id FROM runs)';
  return `in_range AS (
        SELECT id FROM runs WHERE created_at >= :since
        UNION SELECT id FROM runs WHERE done_at >= :since
        UNION SELECT child.id FROM runs child WHERE child.parent_run_id IN (SELECT id FROM runs WHERE done_at >= :since)
      )`;
}

/**
 * The shape of the runs of the milestones named `:...<param>`, one row for each: `epics`, the top-level runs with a
 * subtask, and `subtasks`. Found from the runs of the milestones by their index, never over every run.
 */
export const shapeSql = (
  param: string,
): string => `SELECT milestone_id, CAST(SUM(epics) AS integer) AS epics, CAST(SUM(subtasks) AS integer) AS subtasks FROM (
    SELECT top.milestone_id AS milestone_id,
      COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM runs child WHERE child.parent_run_id = top.id)) AS epics, 0 AS subtasks
    FROM runs top WHERE top.parent_run_id IS NULL AND top.milestone_id IN (:...${param}) GROUP BY top.milestone_id
    UNION ALL
    SELECT top.milestone_id, 0, COUNT(*) FROM runs top JOIN runs child ON child.parent_run_id = top.id
    WHERE top.parent_run_id IS NULL AND top.milestone_id IN (:...${param}) GROUP BY top.milestone_id
  ) counted GROUP BY milestone_id`;
