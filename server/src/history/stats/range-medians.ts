import { EPIC_MS, exactMedianSql } from '../kept-figures/units/unit-sql';
import { mergedRunSql, plannedRunSql, skippedRunSql } from '../run-state';

/** The medians of one kind of unit, a task or an epic; null for a median over no finished unit. */
export interface UnitMedians {
  /** The median spend in cents' precision: an epic's is its own and its subtasks' spend together. */
  medianUsd: number | null;
  /** The median time in milliseconds of the units with a time above 0. */
  medianMs: number | null;
  medianReturns: number | null;
}

/** Every median of the Stats of a range, as the database worked them out. */
export interface StatsMedians {
  range: { doneMs: number | null; toMergeMs: number | null };
  /** The median time to merge of the runs created on each local day that has one. */
  days: Map<string, number>;
  tasks: UnitMedians;
  epics: UnitMedians;
}

export interface MedianRow {
  kind: 'range' | 'day' | 'task' | 'epic';
  day: string | null;
  doneMs: number | string | null;
  toMergeMs: number | string | null;
  usd: number | string | null;
  ms: number | string | null;
  returns: number | string | null;
}

/** The condition that holds when `condition` does not, also for a run with no state, whose condition is unknown. */
export const not = (condition: string): string => `NOT COALESCE(${condition}, FALSE)`;

const ISO_TIME = String.raw`'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$'`;

/** The time in the text `expression`, or null when the text is not a time, so that one bad value fails no statement. */
const timeOf = (expression: string): string =>
  `(CASE WHEN ${expression} ~ ${ISO_TIME} THEN (${expression})::timestamptz END)`;

/** A median rounded to a whole number half up, from the exact median of the aggregate `expression`. */
export const roundedMedian = (expression: string, filter = ''): string =>
  `FLOOR(${exactMedianSql(expression)}${filter} + 0.5)`;

/**
 * The one statement that works out every median of the Stats, over the runs created at `:since` or later (every run
 * when not `ranged`), found by the index on when a run was created. It returns one row for the range, one for each local
 * day (`:tzOffset` minutes behind UTC) and one for each kind of unit.
 *
 * The counted runs are the top-level runs that are not planned; their subtasks are the runs of the set that name them.
 * An epic is a counted run with a subtask, spending and returning what its subtasks do. A task is a counted run without
 * one, or a subtask, and a skipped one is neither. Only the units whose status is done are medians.
 */
export function rangeMediansSql(ranged: boolean): string {
  const since = (alias: string): string => (ranged ? ` AND ${alias}.created_at >= :since` : '');
  const latestMerge = `(SELECT CASE WHEN BOOL_AND(${timeOf("fact.value ->> 'at'")} IS NOT NULL)
        THEN MAX(${timeOf("fact.value ->> 'at'")}) END FROM jsonb_each(
        CASE WHEN ${mergedRunSql('r')} THEN CASE WHEN jsonb_typeof(r.merge_outcome::jsonb -> 'merged') = 'object'
          THEN r.merge_outcome::jsonb -> 'merged' ELSE '{}'::jsonb END ELSE '{}'::jsonb END) fact)`;
  return `WITH counted AS (
      SELECT r.id, r.created_at, r.done_at, r.status, r.state, r.merge_outcome,
        r.spent_usd AS own_usd, r.active_ms AS own_ms, r.returns AS own_returns
      FROM runs r WHERE r.parent_run_id IS NULL AND ${not(plannedRunSql('r'))}${since('r')}
    ), kids AS (
      SELECT kid.parent_run_id AS parent_id, kid.status, kid.state, kid.merge_outcome,
        kid.spent_usd, kid.active_ms, kid.returns
      FROM counted JOIN runs kid ON kid.parent_run_id = counted.id${since('kid')}
    ), kid_sums AS (
      SELECT parent_id, COUNT(*) AS subtasks, SUM(spent_usd) AS usd, SUM(active_ms) AS ms, SUM(returns) AS returns
      FROM kids GROUP BY parent_id
    ), totals AS (
      SELECT r.*, COALESCE(sums.subtasks, 0) AS subtasks, r.own_usd + COALESCE(sums.usd, 0) AS usd,
        r.own_ms + COALESCE(sums.ms, 0) AS ms, r.own_returns + COALESCE(sums.returns, 0) AS returns
      FROM counted r LEFT JOIN kid_sums sums ON sums.parent_id = r.id
    ), merges AS (
      SELECT day, GREATEST(0, ROUND(EXTRACT(EPOCH FROM (merged_at - done_at)) * 1000)) AS ms FROM (
        SELECT to_char((r.created_at::timestamptz AT TIME ZONE 'UTC') - CAST(:tzOffset AS integer) * interval '1 minute',
            'YYYY-MM-DD') AS day, ${timeOf('r.done_at')} AS done_at, ${latestMerge} AS merged_at
        FROM totals r WHERE r.status = 'done' AND r.done_at IS NOT NULL
      ) done_runs WHERE merged_at IS NOT NULL AND done_at IS NOT NULL
    ), units AS (
      SELECT 'epic' AS kind, r.status, r.usd, ${EPIC_MS} AS ms, r.returns FROM totals r WHERE r.subtasks > 0
      UNION ALL
      SELECT 'task', r.status, r.own_usd, r.own_ms, r.own_returns FROM totals r
      WHERE r.subtasks = 0 AND ${not(skippedRunSql('r'))}
      UNION ALL
      SELECT 'task', kid.status, kid.spent_usd, kid.active_ms, kid.returns FROM kids kid
      WHERE ${not(skippedRunSql('kid'))}
    )
    SELECT 'range' AS kind, NULL::text AS day,
      (SELECT ${roundedMedian('ms')} FROM totals WHERE status = 'done' AND ms > 0) AS "doneMs",
      (SELECT ${roundedMedian('ms')} FROM merges) AS "toMergeMs",
      NULL::double precision AS usd, NULL::double precision AS ms, NULL::double precision AS returns
    UNION ALL
    SELECT 'day', day, NULL, ${roundedMedian('ms')}, NULL, NULL, NULL FROM merges GROUP BY day
    UNION ALL
    SELECT kind, NULL, NULL, NULL, FLOOR(${exactMedianSql('usd')} * 100 + 0.5) / 100,
      ${roundedMedian('ms', ' FILTER (WHERE ms > 0)')}, ${roundedMedian('returns')}
    FROM units WHERE status = 'done' GROUP BY kind`;
}

const numberOf = (value: number | string | null): number | null => (value === null ? null : Number(value));

/** The medians of the rows `rangeMediansSql` returned; a kind of unit with no finished unit has no row and null medians. */
export function parseMedians(found: MedianRow[]): StatsMedians {
  const medians: StatsMedians = {
    range: { doneMs: null, toMergeMs: null },
    days: new Map(),
    tasks: { medianUsd: null, medianMs: null, medianReturns: null },
    epics: { medianUsd: null, medianMs: null, medianReturns: null },
  };
  for (const row of found) {
    if (row.kind === 'range') {
      medians.range = { doneMs: numberOf(row.doneMs), toMergeMs: numberOf(row.toMergeMs) };
    } else if (row.kind === 'day') {
      if (row.day !== null && row.toMergeMs !== null) medians.days.set(row.day, Number(row.toMergeMs));
    } else {
      medians[row.kind === 'task' ? 'tasks' : 'epics'] = {
        medianUsd: numberOf(row.usd),
        medianMs: numberOf(row.ms),
        medianReturns: numberOf(row.returns),
      };
    }
  }
  return medians;
}
