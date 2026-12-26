import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The index of the Stats medians of a range: the top-level runs by when they were created, which the statement reads
 * for the runs of the range and never goes over every top-level run for.
 */
export class RangeIndexes1802300000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_runs_top_created_at" ON "runs" ("created_at") WHERE "parent_run_id" IS NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS "IDX_runs_top_created_at"');
  }
}
