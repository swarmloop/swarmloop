import type { MigrationInterface, QueryRunner } from 'typeorm';
import { verdictRunsSql } from '../../documents/review-verdict';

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

/** The runs that have a verdict, read once for the whole table instead of once for each run. */
const VERDICT_RUNS = `verdict AS MATERIALIZED (${verdictRunsSql('$2::text[]')})`;

/**
 * A run past code review with no verdict reads skipped: its open code-review row is set to skipped, or added, unless it
 * already reads skipped or again. A run is past it when its current step comes after it, or it is done at it.
 */
const PASSED_WITHOUT_VERDICT = `
WITH ${VERDICT_RUNS},
order_of AS (SELECT step, pos FROM unnest($1::text[]) WITH ORDINALITY AS o(step, pos)),
past AS (
  SELECT r.id FROM runs r
  JOIN order_of c ON c.step = r.current_step
  JOIN order_of cr ON cr.step = 'code-review'
  WHERE (c.pos > cr.pos OR (r.status = 'done' AND r.current_step = 'code-review')) AND NOT EXISTS (SELECT 1 FROM verdict v WHERE v.run_id = r.id)
),
newest AS (
  SELECT DISTINCT ON (s.run_id) s.run_id, s.status FROM step_stats s
  WHERE s.step = 'code-review' AND s.run_id IN (SELECT id FROM past)
  ORDER BY s.run_id, (s.finished_at IS NULL) DESC, s.id DESC
)
INSERT INTO step_stats (run_id, step, status)
SELECT p.id, 'code-review', 'skipped' FROM past p
LEFT JOIN newest n ON n.run_id = p.id
WHERE n.status IS NULL OR n.status NOT IN ('skipped', 'again')
ON CONFLICT (run_id, step) WHERE finished_at IS NULL
DO UPDATE SET status = 'skipped' WHERE step_stats.status <> 'skipped'`;

/** A run that stands before code review with no verdict has no open code-review row that reads done. */
const BEFORE_WITHOUT_VERDICT = `
WITH ${VERDICT_RUNS}
DELETE FROM step_stats s USING runs r, (SELECT step, pos FROM unnest($1::text[]) WITH ORDINALITY AS o(step, pos)) c,
  (SELECT pos FROM unnest($1::text[]) WITH ORDINALITY AS o(step, pos) WHERE step = 'code-review') cr
WHERE s.run_id = r.id AND c.step = r.current_step AND c.pos < cr.pos
  AND s.step = 'code-review' AND s.finished_at IS NULL AND s.status = 'done'
  AND NOT EXISTS (SELECT 1 FROM verdict v WHERE v.run_id = r.id)`;

/**
 * The current step of a run that is no longer running is found by its open running row at start: the partial index
 * holds those rows only. Then old runs get the same as new ones: code review with no verdict never reads done. Nothing is
 * dropped but an open row that read done before code review, and run twice the migration changes nothing more.
 */
export class ReviewWithoutVerdict1804000000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_step_stats_running" ON "step_stats" ("run_id") WHERE "finished_at" IS NULL AND "status" = 'running'`,
    );
    await queryRunner.query(PASSED_WITHOUT_VERDICT, [STEP_ORDER, REVIEWERS]);
    await queryRunner.query(BEFORE_WITHOUT_VERDICT, [STEP_ORDER, REVIEWERS]);
  }

  /** Nothing is undone: the migration only corrects rows. The way back is the pre-migration dump. */
  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_step_stats_running"`);
  }
}
