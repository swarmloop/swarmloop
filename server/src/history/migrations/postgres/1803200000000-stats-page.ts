import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * What the Stats page reads: the shell edits of a run's subtasks, kept on the parent like its other subtask figures, filled
 * once from the parts' shell edits; the top-level run indexes the page's sorts and totals read by; and the index of a
 * check command by its hash, which finds the newest name of each command without reading every row.
 */
export class StatsPage1803200000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "runs" ADD COLUMN IF NOT EXISTS "subtasks_shell_edits" integer NOT NULL DEFAULT 0`,
    );
    await queryRunner.query(
      `UPDATE "runs" AS parent SET "subtasks_shell_edits" = (SELECT SUM(child."shell_edits") FROM "runs" child
         WHERE child."parent_run_id" = parent."id")
       WHERE parent."parent_run_id" IS NULL AND EXISTS (SELECT 1 FROM "runs" child WHERE child."parent_run_id" = parent."id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_runs_top_cost" ON "runs" (("spent_usd" + "subtasks_usd"), "id") WHERE "parent_run_id" IS NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_runs_top_returns" ON "runs" (("returns" + "subtasks_returns"), "id") WHERE "parent_run_id" IS NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_runs_top_time" ON "runs" (("active_ms" + "subtasks_active_ms"), "id") WHERE "parent_run_id" IS NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_runs_top_shell_edits" ON "runs" (("shell_edits" + "subtasks_shell_edits"), "id") WHERE "parent_run_id" IS NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_check_commands_command" ON "check_commands" (md5("command"), "id")`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_check_commands_command"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_runs_top_shell_edits"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_runs_top_time"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_runs_top_returns"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_runs_top_cost"`);
    await queryRunner.query(`ALTER TABLE "runs" DROP COLUMN IF EXISTS "subtasks_shell_edits"`);
  }
}
