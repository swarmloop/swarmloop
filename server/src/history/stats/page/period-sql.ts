import { PROMPT_FOR_TITLE } from '../../documents/title-marks';
import { EPIC_MS, exactMedianSql } from '../../kept-figures/units/unit-sql';
import { mergedRunSql, plannedRunSql, skippedRunSql } from '../../run-state';

/** The condition that holds when `condition` does not, also for a run with no state, whose condition is unknown. */
export const not = (condition: string): string => `NOT COALESCE(${condition}, FALSE)`;

/** A median rounded to a whole number half up, from the exact median of the aggregate `expression`. */
const roundedMedian = (expression: string, filter = ''): string =>
  `FLOOR(${exactMedianSql(expression)}${filter} + 0.5)`;

/** The unit's bucket: the local day or hour its run started in, `:tzOffset` minutes behind UTC, in the text `:format` gives. */
const BUCKET = `to_char((r.created_at::timestamptz AT TIME ZONE 'UTC') - CAST(:tzOffset AS integer) * interval '1 minute', :format)`;

/** The median of `expression` in whole cents, rounded half up, over the rows `filter` keeps. */
const centsMedian = (expression: string, filter: string): string =>
  `FLOOR(${exactMedianSql(expression)}${filter} * 100 + 0.5) / 100`;

/** A run that is done by its status, as the runs' own counts read it: the units and the dearest counts read it. */
const DONE_BY_STATUS = `(r.status = 'done')`;

/**
 * The common table expressions of a window `[:fromUtc, :toUtc)`, each found by the index on when its rows were created:
 * `counted` the top-level runs that are not planned, `windowed` those and the parts of a counted parent, and `units` the
 * tasks and epics of the window: an epic is a run with parts, a task a run without parts or a part, skipped ones left out.
 */
export const WINDOW_CTES = `counted AS (
    SELECT r.id, r.key, r.status, r.state, r.created_at, r.done_at, r.merge_outcome, r.spent_usd, r.subtasks_usd,
      r.returns, r.subtasks_returns, r.active_ms, r.subtasks_active_ms,
      EXISTS (SELECT 1 FROM runs k WHERE k.parent_run_id = r.id) AS has_parts
    FROM runs r
    WHERE r.parent_run_id IS NULL AND r.created_at >= :fromUtc AND r.created_at < :toUtc AND ${not(plannedRunSql('r'))}
  ), windowed AS (
    SELECT id, status, state, created_at, done_at, merge_outcome, spent_usd, subtasks_usd, returns, subtasks_returns,
      active_ms, subtasks_active_ms, has_parts FROM counted
    UNION ALL
    SELECT part.id, part.status, part.state, part.created_at, part.done_at, part.merge_outcome, part.spent_usd,
      part.subtasks_usd, part.returns, part.subtasks_returns, part.active_ms, part.subtasks_active_ms, FALSE
    FROM runs part JOIN runs top ON top.id = part.parent_run_id
    WHERE part.parent_run_id IS NOT NULL AND part.created_at >= :fromUtc AND part.created_at < :toUtc
      AND ${not(plannedRunSql('top'))}
  ), units AS (
    SELECT CASE WHEN r.has_parts THEN 'epic' ELSE 'task' END AS kind, ${DONE_BY_STATUS} AS done, r.status,
      r.spent_usd + r.subtasks_usd AS usd, r.returns + r.subtasks_returns AS returns,
      CASE WHEN r.has_parts THEN ${EPIC_MS} ELSE r.active_ms END AS ms, ${BUCKET} AS bucket
    FROM windowed r WHERE r.has_parts OR ${not(skippedRunSql('r'))}
  )`;

/** The totals of the tasks or of the epics: finished, in progress, failed, the averages, medians and returns of the done ones. */
export function unitsSql(kind: 'task' | 'epic'): string {
  return `(SELECT jsonb_build_object(
    'finished', COUNT(*) FILTER (WHERE u.done),
    'failed', COUNT(*) FILTER (WHERE NOT u.done AND u.status = 'failed'),
    'active', COUNT(*) FILTER (WHERE NOT u.done AND u.status IS DISTINCT FROM 'failed'),
    'averageUsd', AVG(u.usd) FILTER (WHERE u.done),
    'medianUsd', ${centsMedian('u.usd', ' FILTER (WHERE u.done AND u.usd > 0)')},
    'medianMs', ${roundedMedian('u.ms', ' FILTER (WHERE u.done AND u.ms > 0)')},
    'back', COUNT(*) FILTER (WHERE u.done AND u.returns > 0),
    'medianReturns', ${roundedMedian('u.returns', ' FILTER (WHERE u.done)')},
    'firstTry', COUNT(*) FILTER (WHERE u.done AND u.returns = 0)
  ) FROM units u WHERE u.kind = '${kind}')`;
}

/** One row for each bucket that holds a task or an epic: the done counts, the medians of the done tasks and the first-try share. */
export const BUCKETS_SQL = `(SELECT COALESCE(jsonb_agg(jsonb_build_object('key', b.bucket, 'tasksDone', b.tasks_done,
    'epicsDone', b.epics_done, 'taskMedianUsd', b.task_usd, 'taskMedianMs', b.task_ms, 'firstTryShare', b.first_try)
    ORDER BY b.bucket), '[]'::jsonb)
  FROM (SELECT u.bucket, COUNT(*) FILTER (WHERE u.kind = 'task' AND u.done) AS tasks_done,
    COUNT(*) FILTER (WHERE u.kind = 'epic' AND u.done) AS epics_done,
    ${centsMedian('u.usd', " FILTER (WHERE u.kind = 'task' AND u.done AND u.usd > 0)")} AS task_usd,
    ${roundedMedian('u.ms', " FILTER (WHERE u.kind = 'task' AND u.done AND u.ms > 0)")} AS task_ms,
    COUNT(*) FILTER (WHERE u.kind = 'task' AND u.done AND u.returns = 0)::double precision
      / NULLIF(COUNT(*) FILTER (WHERE u.kind = 'task' AND u.done), 0) AS first_try
    FROM units u GROUP BY u.bucket) b)`;

/** The totals of the counted runs: done and failed by status, merged, and the median time of the done ones. */
export const RUNS_SQL = `(SELECT jsonb_build_object(
    'total', COUNT(*),
    'done', COUNT(*) FILTER (WHERE r.status = 'done'),
    'active', COUNT(*) FILTER (WHERE r.status IS DISTINCT FROM 'done' AND r.status IS DISTINCT FROM 'failed'),
    'failed', COUNT(*) FILTER (WHERE r.status = 'failed'),
    'merged', COUNT(*) FILTER (WHERE ${mergedRunSql('r')}),
    'medianMs', ${roundedMedian('r.active_ms + r.subtasks_active_ms', " FILTER (WHERE r.status = 'done' AND r.active_ms + r.subtasks_active_ms > 0)")}
  ) FROM counted r)`;

/** How many counted runs came back 0, 1, 2, 3 and 4 or more times, by their returns and their subtasks' returns. */
export const CAME_BACK_SQL = `(SELECT jsonb_build_array(
    COUNT(*) FILTER (WHERE r.returns + r.subtasks_returns = 0),
    COUNT(*) FILTER (WHERE r.returns + r.subtasks_returns = 1),
    COUNT(*) FILTER (WHERE r.returns + r.subtasks_returns = 2),
    COUNT(*) FILTER (WHERE r.returns + r.subtasks_returns = 3),
    COUNT(*) FILTER (WHERE r.returns + r.subtasks_returns >= 4)
  ) FROM counted r)`;

/** The spend of the window: every quarter row that starts in it, planner turns included. */
export const SPEND_SQL = `(SELECT COALESCE(SUM(q.usd), 0) FROM figure_quarters q WHERE q.at >= :fromUtc AND q.at < :toUtc)`;

/** The server stalls that began in the window. */
export const STALLS_SQL = `(SELECT COUNT(*) FROM server_stalls s WHERE s.started_at >= :fromUtc AND s.started_at < :toUtc)`;

/**
 * The dearest done unit of the window: an epic when `epics`, else any done counted run. Its title and prompt head are read
 * for that one row only; its time is an epic's span or a run's active time.
 */
export function dearestSql(epics: boolean): string {
  const ms = epics ? EPIC_MS : 'r.active_ms + r.subtasks_active_ms';
  const where = epics ? `r.has_parts AND ${DONE_BY_STATUS}` : DONE_BY_STATUS;
  const cost = 'r.spent_usd + r.subtasks_usd';
  return `(SELECT jsonb_build_object('id', d.id, 'key', d.key, 'title', run.title, 'prompt', ${PROMPT_FOR_TITLE},
      'usd', d.usd, 'tasks', d.tasks, 'ms', d.ms, 'returns', d.returns)
    FROM (SELECT r.id, r.key, ${cost} AS usd, (SELECT COUNT(*) FROM runs k WHERE k.parent_run_id = r.id AND ${not(skippedRunSql('k'))}) AS tasks,
        ${ms} AS ms, r.returns + r.subtasks_returns AS returns
      FROM counted r WHERE ${where} ORDER BY ${cost} DESC, r.id LIMIT 1) d
    JOIN runs run ON run.id = d.id)`;
}
