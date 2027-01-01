import type { MigrationInterface, QueryRunner } from 'typeorm';

/** The reviewers a run can hold reviews of, the current and the retired ones. A migration keeps its own copy of them. */
const REVIEWERS = ['requirements', 'code', 'behavior', 'quality', 'regressions', 'security', 'performance'];

/** The reviewers a code review that runs again marks again with it. A migration keeps its own copy of them. */
const CURRENT_REVIEWERS = ['requirements', 'code', 'behavior'];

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

/** The steps of each phase, as a flow row names the phases it runs. A migration keeps its own copy of them. */
const PHASE_STEPS = `(VALUES
  ('planning', 'requirements'), ('planning', 'prepare'), ('planning', 'research'), ('planning', 'plan'),
  ('planning', 'plan-improve'), ('implementation', 'branch'), ('implementation', 'implement'),
  ('implementation', 'implement-improve'), ('checks', 'checks'), ('code-review', 'code-review'),
  ('ci', 'commit'), ('ci', 'merge-request'), ('ci', 'pipeline')
) AS p(phase, step)`;

/**
 * A reviewer that launched in an attempt the run knows, and stored no visit, no row and no decision, read failed: it was
 * cut. It gets an unfinished failed row. The candidates are the runs that stand at code review or have a code-review
 * visit, so the events are read by the run index for those runs only.
 */
const CUT_REVIEWERS = `
WITH names AS (SELECT unnest($1::text[]) AS name),
candidates AS (
  SELECT r.id, r.active_attempt FROM runs r
  WHERE r.current_step = 'code-review'
    OR EXISTS (SELECT 1 FROM step_stats s WHERE s.run_id = r.id AND s.step = 'code-review')
)
INSERT INTO step_stats (run_id, step, status)
SELECT c.id, 'code-review-' || n.name, 'failed'
FROM candidates c
CROSS JOIN names n
WHERE NOT EXISTS (SELECT 1 FROM step_stats s WHERE s.run_id = c.id AND s.step = 'code-review-' || n.name)
  AND NOT EXISTS (
    SELECT 1 FROM documents d
    WHERE d.run_id = c.id AND d.kind IN ('review_' || n.name, 'review_' || n.name || '_result')
  )
  AND EXISTS (
    SELECT 1 FROM step_events e
    WHERE e.run_id = c.id AND e.step = 'code-review-' || n.name AND e.kind IN ('agent.launched', 'agent.relaunched')
      AND (e.attempt_id = c.active_attempt
        OR e.attempt_id IN (SELECT s.attempt_id FROM step_stats s WHERE s.run_id = c.id AND s.attempt_id IS NOT NULL))
  )
ON CONFLICT (run_id, step) WHERE finished_at IS NULL DO NOTHING`;

/**
 * The steps the latest rebase of a run that has not finished marked to run again, and that have not run since, read
 * again where they have a visit: the run's own step reads the run's status. A code review that runs again marks its
 * current reviewers that have a visit with it.
 */
const AGAIN_ROWS = `
WITH order_of AS (SELECT step, pos FROM unnest($1::text[]) WITH ORDINALITY AS o(step, pos)),
rebased AS (
  SELECT DISTINCT ON (f.run_id) f.run_id, f.phases, f.from_step, f.created_at
  FROM flows f JOIN runs r ON r.id = f.run_id
  WHERE f.cause = 'rebase' AND r.status <> 'done'
  ORDER BY f.run_id, f.id DESC
),
marked AS (
  SELECT b.run_id, b.created_at, p.step
  FROM rebased b
  JOIN ${PHASE_STEPS} ON strpos(b.phases, '"' || p.phase || '"') > 0
  JOIN order_of o ON o.step = p.step
  LEFT JOIN order_of f ON f.step = b.from_step
  WHERE o.pos >= COALESCE(f.pos, 1)
),
newest AS (
  SELECT DISTINCT ON (s.run_id, s.step) s.run_id, s.step, s.finished_at
  FROM step_stats s
  WHERE s.finished_at IS NOT NULL AND s.run_id IN (SELECT run_id FROM rebased)
  ORDER BY s.run_id, s.step, s.id DESC
),
awaiting AS (
  SELECT m.run_id, m.step, n.finished_at IS NOT NULL AS has_visit
  FROM marked m
  JOIN runs r ON r.id = m.run_id
  LEFT JOIN newest n ON n.run_id = m.run_id AND n.step = m.step
  WHERE m.step <> r.current_step AND (n.finished_at IS NULL OR n.finished_at <= m.created_at)
),
reviewers AS (
  SELECT a.run_id, 'code-review-' || n.name AS step
  FROM awaiting a
  CROSS JOIN (SELECT unnest($2::text[]) AS name) n
  JOIN newest v ON v.run_id = a.run_id AND v.step = 'code-review-' || n.name
  WHERE a.step = 'code-review'
)
INSERT INTO step_stats (run_id, step, status)
SELECT run_id, step, 'again' FROM awaiting WHERE has_visit
UNION
SELECT run_id, step, 'again' FROM reviewers
ON CONFLICT (run_id, step) WHERE finished_at IS NULL DO NOTHING`;

/**
 * A step ahead of the run's current step whose newest visit did not end done, skipped or returned read done before, a
 * waiting visit of a loop step aside, which now reads waited. It gets an unfinished done row, unless it has an open row
 * already (an again row stays). Code review has its own rows, set by its verdict.
 */
const AHEAD_ROWS = `
WITH order_of AS (SELECT step, pos FROM unnest($1::text[]) WITH ORDINALITY AS o(step, pos)),
newest AS (
  SELECT DISTINCT ON (run_id, step) run_id, step, status
  FROM step_stats WHERE finished_at IS NOT NULL
  ORDER BY run_id, step, id DESC
)
INSERT INTO step_stats (run_id, step, status)
SELECT r.id, n.step, 'done'
FROM runs r
JOIN order_of c ON c.step = r.current_step
JOIN newest n ON n.run_id = r.id
JOIN order_of a ON a.step = n.step AND a.pos > c.pos
WHERE n.step NOT IN ('done', 'code-review')
  AND n.status NOT IN ('done', 'skipped', 'returned')
  AND NOT (n.status = 'waiting' AND n.step IN ('checks', 'pipeline'))
ON CONFLICT (run_id, step) WHERE finished_at IS NULL DO NOTHING`;

/**
 * Adds unfinished rows where a run written before the status was stored once would read differently: a reviewer that was
 * cut with no visit, the steps a rebase marked to run again, and the steps ahead of the current one that read done. It
 * adds rows only, and running it again adds nothing. The way back is the pre-migration dump the server takes at start.
 */
export class OldRunRows1804100000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(CUT_REVIEWERS, [REVIEWERS]);
    await queryRunner.query(AGAIN_ROWS, [STEP_ORDER, CURRENT_REVIEWERS]);
    await queryRunner.query(AHEAD_ROWS, [STEP_ORDER]);
  }

  /** Nothing is undone: the migration only adds rows. The way back is the pre-migration dump. */
  async down(): Promise<void> {}
}
