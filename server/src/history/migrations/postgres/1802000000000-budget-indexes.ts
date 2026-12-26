import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The indexes of the reads of a run list that scanned the whole `runs` table on a large database: the runs in a status
 * or a state, the runs of a milestone and the first run by its creation time. The partial one is the tasks the backlog
 * pass reads that are not merged or skipped.
 */
export class BudgetIndexes1802000000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_runs_status" ON "runs" ("status")`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_runs_state" ON "runs" ("state")`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_runs_milestone_id" ON "runs" ("milestone_id")`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_runs_created_at" ON "runs" ("created_at")`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_runs_open_tasks" ON "runs" ("backlog_id") WHERE "task_status" IS NULL OR "task_status" NOT IN ('merged', 'skipped')`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS "IDX_runs_open_tasks"');
    await queryRunner.query('DROP INDEX IF EXISTS "IDX_runs_created_at"');
    await queryRunner.query('DROP INDEX IF EXISTS "IDX_runs_milestone_id"');
    await queryRunner.query('DROP INDEX IF EXISTS "IDX_runs_state"');
    await queryRunner.query('DROP INDEX IF EXISTS "IDX_runs_status"');
  }
}
