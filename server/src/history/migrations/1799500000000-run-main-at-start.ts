import type { MigrationInterface, QueryRunner } from 'typeorm';

/** The state of each repository's main when a run started. A database that `synchronize` built already has the column. */
export class RunMainAtStart1799500000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    const columns = (await queryRunner.query(`PRAGMA table_info("runs")`)) as { name: string }[];
    if (!columns.some((existing) => existing.name === 'main_at_start')) {
      await queryRunner.query(`ALTER TABLE "runs" ADD COLUMN "main_at_start" text`);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const columns = (await queryRunner.query(`PRAGMA table_info("runs")`)) as { name: string }[];
    if (columns.some((existing) => existing.name === 'main_at_start')) {
      await queryRunner.query(`ALTER TABLE "runs" DROP COLUMN "main_at_start"`);
    }
  }
}
