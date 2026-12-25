import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The finished runs the checks report pass has not looked at yet: one row per run, written in the same write that sets
 * the run's `done_at`, and removed by the pass when it has handled the run. It adds only a table, and running it again
 * changes nothing.
 */
export class ChecksPendingRuns1801800000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE IF NOT EXISTS "checks_pending_runs" (
      "run_id" bigint PRIMARY KEY,
      "created_at" text NOT NULL
    )`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS "checks_pending_runs"');
  }
}
