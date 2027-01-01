import type { MigrationInterface, QueryRunner } from 'typeorm';

/** The reviewers a run can hold reviews of, the current and the retired ones. A migration keeps its own copy of them. */
const REVIEWERS = ['requirements', 'code', 'behavior', 'quality', 'regressions', 'security', 'performance'];

/** The steps of a run in their order. A migration keeps its own copy of them. */
const STEP_ORDER = [
  'requirements',
  'prepare',
  'research',
  'plan',
  'plan-improve',
  'branch',
  'implement',
  'implement-improve',
  'checks',
  'code-review',
  'commit',
  'merge-request',
  'pipeline',
  'done',
];

/** A reviewer's row is done where the planner ruled its finding out: the review of that round says so on its code-review row. */
const RULED_OUT_DONE = `
WITH names AS (SELECT unnest($1::text[]) AS name),
ruled AS (
  SELECT cr.id AS review_id, cr.run_id, n.name
  FROM step_stats cr
  JOIN documents d ON d.step_stat_id = cr.id AND d.run_id = cr.run_id
  JOIN names n ON d.kind = 'review_' || n.name
  WHERE cr.step = 'code-review' AND cr.finished_at IS NOT NULL
    AND d.body ~ '(^|\\n)reason: The planner ruled the finding out'
),
target AS (
  SELECT DISTINCT ON (r.review_id, r.name) s.id
  FROM ruled r
  JOIN step_stats s ON s.run_id = r.run_id AND s.step = 'code-review-' || r.name
    AND s.finished_at IS NOT NULL AND s.id < r.review_id
  ORDER BY r.review_id, r.name, s.id DESC
)
UPDATE step_stats SET status = 'done'
WHERE id IN (SELECT id FROM target) AND finished_at IS NOT NULL AND status IN ('waiting', 'returned')`;

/**
 * A visit that sent work back is returned: it stored a return document, or a loop event of its step was written in its
 * window (after the previous visit of its step, up to its end). A visit that only waited stays waiting.
 */
const RETURNED_VISITS = `
WITH visits AS (
  SELECT s.id, s.run_id, s.step, s.status, s.finished_at,
    LAG(s.finished_at) OVER (PARTITION BY s.run_id, s.step ORDER BY s.finished_at, s.id) AS previous_at
  FROM step_stats s
  WHERE s.finished_at IS NOT NULL AND s.step IN ('commit', 'checks', 'code-review', 'pipeline')
),
by_loop AS (
  SELECT DISTINCT v.id
  FROM visits v
  JOIN loop_events le ON le.run_id = v.run_id
    AND le.counter = CASE v.step WHEN 'checks' THEN 'checks' WHEN 'pipeline' THEN 'pipeline' WHEN 'code-review' THEN 'review' END
  WHERE le.created_at <= v.finished_at AND (v.previous_at IS NULL OR le.created_at > v.previous_at)
)
UPDATE step_stats SET status = 'returned'
WHERE finished_at IS NOT NULL AND status = 'waiting' AND id IN (
  SELECT v.id FROM visits v
  WHERE v.status = 'waiting' AND (
    v.id IN (SELECT id FROM by_loop)
    OR EXISTS (SELECT 1 FROM documents d WHERE d.step_stat_id = v.id AND d.kind = 'return' AND d.body ~ '\\S')
  )
)`;

/**
 * The decision a rendered review names, read as the board reads it (legacyReview): the last line that names ok or return,
 * in any case, after any backticks, asterisks or spaces. Null when no line names one.
 */
function renderedDecision(body: string): string {
  return `(SELECT lower(x.m[1]) FROM (
    SELECT regexp_match(l.line, '^[\`*[:space:]]*decision:[[:space:]]*(ok|return)\\y', 'i') AS m, l.n
    FROM regexp_split_to_table(${body}, '\\r?\\n') WITH ORDINALITY AS l(line, n)
  ) x WHERE x.m IS NOT NULL ORDER BY x.n DESC LIMIT 1)`;
}

/**
 * A reviewer's row is returned where its stored result says return. A reviewer that asked a question stays waiting,
 * unless a review loop named it after its row and before its next row: then the finding held.
 */
const RETURNED_REVIEWERS = `
WITH names AS (SELECT unnest($1::text[]) AS name),
reviewers AS (
  SELECT s.id, s.run_id, s.step, n.name, s.status, s.finished_at,
    LEAD(s.finished_at) OVER (PARTITION BY s.run_id, s.step ORDER BY s.finished_at, s.id) AS next_at
  FROM step_stats s
  JOIN names n ON s.step = 'code-review-' || n.name
  WHERE s.finished_at IS NOT NULL
),
flags AS (
  SELECT r.id, r.run_id, r.name, r.status, r.finished_at, r.next_at,
    COALESCE(bool_or(d.kind = 'review_' || r.name || '_result'), false) AS has_result,
    COALESCE(bool_or(d.kind = 'review_' || r.name || '_result' AND d.body LIKE '%"decision":"return"%'), false) AS result_return,
    COALESCE(bool_or(d.kind = 'review_' || r.name || '_result' AND d.body ~ '"question":"[^"]'), false) AS result_asks,
    COALESCE(bool_or(d.kind = 'review_' || r.name AND ${renderedDecision('d.body')} = 'return'), false) AS rendered_return
  FROM reviewers r
  LEFT JOIN documents d ON d.step_stat_id = r.id
    AND d.kind IN ('review_' || r.name, 'review_' || r.name || '_result')
  GROUP BY r.id, r.run_id, r.name, r.status, r.finished_at, r.next_at
),
asks_held AS (
  SELECT DISTINCT f.id
  FROM flags f
  JOIN loop_events le ON le.run_id = f.run_id AND le.counter = 'review'
  WHERE f.has_result AND f.result_asks
    AND strpos(',' || le.reason || ',', ',review_' || f.name || ',') > 0
    AND le.created_at > f.finished_at AND (f.next_at IS NULL OR le.created_at < f.next_at)
)
UPDATE step_stats SET status = 'returned'
WHERE finished_at IS NOT NULL AND status = 'waiting' AND id IN (
  SELECT f.id FROM flags f
  WHERE f.status = 'waiting'
    AND CASE WHEN f.has_result THEN f.result_return ELSE f.rendered_return END
    AND (NOT (f.has_result AND f.result_asks) OR f.id IN (SELECT id FROM asks_held))
)`;

/**
 * A reviewer shown only by its documents (an old rendered review, or a retired reviewer) gets an unfinished row with its
 * newest decision: the newest result, or the newest rendered review when it has no result. No decision gives no row.
 */
const REVIEWER_ROWS = `
WITH names AS (SELECT unnest($1::text[]) AS name)
INSERT INTO step_stats (run_id, step, status)
SELECT picked.run_id, 'code-review-' || picked.name, CASE picked.decision WHEN 'return' THEN 'returned' ELSE 'done' END
FROM (
  SELECT DISTINCT ON (d.run_id, n.name) d.run_id, n.name,
    CASE WHEN d.kind = 'review_' || n.name || '_result'
      THEN substring(d.body FROM '"decision":"(return|ok)"')
      ELSE ${renderedDecision('d.body')}
    END AS decision
  FROM documents d
  JOIN names n ON d.kind IN ('review_' || n.name, 'review_' || n.name || '_result')
  WHERE NOT EXISTS (SELECT 1 FROM step_stats s WHERE s.run_id = d.run_id AND s.step = 'code-review-' || n.name)
  ORDER BY d.run_id, n.name, (d.kind = 'review_' || n.name || '_result') DESC, d.id DESC
) picked
WHERE picked.decision IS NOT NULL
ON CONFLICT (run_id, step) WHERE finished_at IS NULL DO NOTHING`;

/** The newest finished row of each step of each run, and the step order as positions. */
const STEP_CTES = `
WITH newest AS (
  SELECT DISTINCT ON (run_id, step) run_id, step, status
  FROM step_stats
  WHERE finished_at IS NOT NULL
  ORDER BY run_id, step, id DESC
),
order_of AS (SELECT step, pos FROM unnest($1::text[]) WITH ORDINALITY AS o(step, pos)),
cur_runs AS (
  SELECT r.id AS run_id, r.status AS run_status, r.current_step, o.pos AS current_pos
  FROM runs r
  JOIN order_of o ON o.step = r.current_step
)`;

/** A passed step that reads something other than done gets an unfinished done row. */
const PASSED_ROWS = `${STEP_CTES}
INSERT INTO step_stats (run_id, step, status)
SELECT c.run_id, s.step, 'done'
FROM cur_runs c
JOIN order_of s ON s.pos < c.current_pos OR (c.run_status = 'done' AND s.step IN (c.current_step, 'done'))
LEFT JOIN newest n ON n.run_id = c.run_id AND n.step = s.step
WHERE n.status IS NULL OR n.status NOT IN ('done', 'skipped', 'returned')
ON CONFLICT (run_id, step) WHERE finished_at IS NULL DO NOTHING`;

/** The current step of a run that has not finished reads the run's status, unless its newest row already says so. */
const CURRENT_ROWS = `${STEP_CTES}
INSERT INTO step_stats (run_id, step, status)
SELECT c.run_id, c.current_step, c.run_status
FROM cur_runs c
LEFT JOIN newest n ON n.run_id = c.run_id AND n.step = c.current_step
WHERE c.run_status <> 'done' AND c.current_step <> 'done' AND (n.status IS NULL OR n.status <> c.run_status)
ON CONFLICT (run_id, step) WHERE finished_at IS NULL DO NOTHING`;

/**
 * Corrects the stored step rows of runs written before the status was stored once. It changes the word of a finished row
 * where the visit's own data says otherwise, and adds unfinished rows where a step would read as not started. It drops
 * nothing and runs again with the same result. The way back is the pre-migration dump the server takes at start.
 */
export class StepStatuses1803800000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(RULED_OUT_DONE, [REVIEWERS]);
    await queryRunner.query(RETURNED_VISITS);
    await queryRunner.query(RETURNED_REVIEWERS, [REVIEWERS]);
    await queryRunner.query(REVIEWER_ROWS, [REVIEWERS]);
    await queryRunner.query(PASSED_ROWS, [STEP_ORDER]);
    await queryRunner.query(CURRENT_ROWS, [STEP_ORDER]);
  }

  /** Nothing is undone: the migration only corrects words and adds rows. The way back is the pre-migration dump. */
  async down(): Promise<void> {}
}
