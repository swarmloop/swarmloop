import type { MigrationInterface, QueryRunner } from 'typeorm';

/** The reviewers a run can hold reviews of, the current and the retired ones. A migration keeps its own copy of them. */
const REVIEWERS = ['requirements', 'code', 'behavior', 'quality', 'regressions', 'security', 'performance'];

/**
 * A reviewer whose newest finished visit is interrupted and that has no unfinished row gets one reading waiting, the word
 * the writer stores for an interrupted visit (history/step-status.ts visitWord). Every interrupted reviewer visit is
 * listed, whatever its kill reason, because the board reads each one as waiting. A reviewer whose newest visit is not
 * interrupted gets no row here.
 */
const WAITED_REVIEWER_ROWS = `
WITH names AS (SELECT unnest($1::text[]) AS name),
newest AS (
  SELECT DISTINCT ON (s.run_id, s.step) s.run_id, s.step, s.status
  FROM step_stats s
  JOIN names n ON s.step = 'code-review-' || n.name
  WHERE s.finished_at IS NOT NULL
  ORDER BY s.run_id, s.step, s.id DESC
)
INSERT INTO step_stats (run_id, step, status)
SELECT v.run_id, v.step, 'waiting'
FROM newest v
WHERE v.status = 'interrupted'
  AND NOT EXISTS (
    SELECT 1 FROM step_stats o WHERE o.run_id = v.run_id AND o.step = v.step AND o.finished_at IS NULL
  )
ON CONFLICT (run_id, step) WHERE finished_at IS NULL DO NOTHING`;

/**
 * Adds the waiting row of each reviewer whose newest finished visit is interrupted, in runs written before the writer
 * stored that row. It adds rows and changes nothing else, and running it again adds nothing.
 */
export class WaitedReviewers1803900000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(WAITED_REVIEWER_ROWS, [REVIEWERS]);
  }

  /** Nothing is undone: the migration only adds rows. The way back is the pre-migration dump. */
  async down(): Promise<void> {}
}
