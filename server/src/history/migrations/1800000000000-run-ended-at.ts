import type { MigrationInterface, QueryRunner } from 'typeorm';

/** When a run reached done or failed. A run that ended before gets its done time, or else its last update. A database that `synchronize` built already has the column. */
export class RunEndedAt1800000000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    const columns = (await queryRunner.query(`PRAGMA table_info("runs")`)) as { name: string }[];
    if (!columns.some((existing) => existing.name === 'ended_at')) {
      await queryRunner.query(`ALTER TABLE "runs" ADD COLUMN "ended_at" text`);
    }
    await queryRunner.query(
      `UPDATE "runs" SET "ended_at" = COALESCE("done_at", "updated_at") WHERE "status" IN ('done', 'failed') AND "ended_at" IS NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const columns = (await queryRunner.query(`PRAGMA table_info("runs")`)) as { name: string }[];
    if (columns.some((existing) => existing.name === 'ended_at')) {
      await queryRunner.query(`ALTER TABLE "runs" DROP COLUMN "ended_at"`);
    }
  }
}
