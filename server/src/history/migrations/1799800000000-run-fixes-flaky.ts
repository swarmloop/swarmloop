import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The flaky check a backlog task fixes, so the planner keeps one fix task per flaky check. A run stored before this
 * column keeps null. A database that `synchronize` built already has the column.
 */
export class RunFixesFlaky1799800000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    const columns = (await queryRunner.query(`PRAGMA table_info("runs")`)) as { name: string }[];
    if (!columns.some((existing) => existing.name === 'fixes_flaky')) {
      await queryRunner.query(`ALTER TABLE "runs" ADD COLUMN "fixes_flaky" text`);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const columns = (await queryRunner.query(`PRAGMA table_info("runs")`)) as { name: string }[];
    if (columns.some((existing) => existing.name === 'fixes_flaky')) {
      await queryRunner.query(`ALTER TABLE "runs" DROP COLUMN "fixes_flaky"`);
    }
  }
}
