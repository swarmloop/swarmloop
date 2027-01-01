import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A step row can now hold only a status while its visit is still open: the columns a visit fills at its end may be empty
 * on such a row. One open row per run and step is held by the database, so a step's status is written into one row.
 * Nothing is dropped: every stored visit keeps its values.
 */
export class OpenStepRows1803700000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "step_stats" ALTER COLUMN "attempt" DROP NOT NULL`);
    await queryRunner.query(`ALTER TABLE "step_stats" ALTER COLUMN "started_at" DROP NOT NULL`);
    await queryRunner.query(`ALTER TABLE "step_stats" ALTER COLUMN "finished_at" DROP NOT NULL`);
    await queryRunner.query(`ALTER TABLE "step_stats" ALTER COLUMN "duration_ms" DROP NOT NULL`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_step_stats_open" ON "step_stats" ("run_id", "step") WHERE "finished_at" IS NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_step_stats_open"`);
  }
}
