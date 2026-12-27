import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The mark of a backlog the owner deleted: its removal runs after the mark, and the reads hide a marked backlog. The index
 * lets the purge of a backlog find its figure quarters by its id, not by a read of every quarter.
 */
export class BacklogDeleting1803100000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "backlogs" ADD COLUMN IF NOT EXISTS "deleting" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_figure_quarters_backlog_id" ON "figure_quarters" ("backlog_id")`,
    );
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_flaky_tests_run_id" ON "flaky_tests" ("run_id")`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_flaky_tests_run_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_figure_quarters_backlog_id"`);
    await queryRunner.query(`ALTER TABLE "backlogs" DROP COLUMN IF EXISTS "deleting"`);
  }
}
