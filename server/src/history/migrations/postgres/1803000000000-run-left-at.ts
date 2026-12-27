import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * When a server that got a stop signal left the run: its cut visit is stored as interrupted, not failed. The index
 * lets that server mark the runs it owns with one update that does not read every run.
 */
export class RunLeftAt1803000000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "runs" ADD COLUMN IF NOT EXISTS "left_at" text`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_runs_running_owner" ON "runs" ("owner_instance") WHERE "status" = 'running'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_runs_running_owner"`);
    await queryRunner.query(`ALTER TABLE "runs" DROP COLUMN IF EXISTS "left_at"`);
  }
}
