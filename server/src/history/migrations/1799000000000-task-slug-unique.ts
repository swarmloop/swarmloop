import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A backlog holds one task of each id, as `backlog_tasks` did through its unique index on the backlog and the slug.
 * A run that no backlog holds has no `backlog_id`, so the index covers only the runs that are tasks.
 */
export class TaskSlugUnique1799000000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_runs_backlog_task" ON "runs" ("backlog_id", "task_id") WHERE "backlog_id" IS NOT NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_runs_backlog_task"`);
  }
}
