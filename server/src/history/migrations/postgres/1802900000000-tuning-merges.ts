import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The index of the merged tasks that tune checks, by backlog and merge time: the Checks and CI page lists the newest of a
 * backlog with one seek, and the rows it holds are those tasks, never every merged run of the backlog.
 */
export class TuningMerges1802900000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_runs_tuning_merge" ON "runs" ("backlog_id", "done_at") WHERE "tunes_checks" IS NOT NULL AND "task_status" = 'merged' AND "parent_run_id" IS NULL AND "done_at" IS NOT NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS "IDX_runs_tuning_merge"');
  }
}
