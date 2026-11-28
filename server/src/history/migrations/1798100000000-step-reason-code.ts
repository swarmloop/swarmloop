import type { MigrationInterface, QueryRunner } from 'typeorm';

/** The code of why a step ended as it did. A database that `synchronize` built already has the column. */
export class StepReasonCode1798100000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    const columns = (await queryRunner.query(`PRAGMA table_info("step_stats")`)) as { name: string }[];
    if (!columns.some((existing) => existing.name === 'reason_code')) {
      await queryRunner.query(`ALTER TABLE "step_stats" ADD COLUMN "reason_code" text`);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const columns = (await queryRunner.query(`PRAGMA table_info("step_stats")`)) as { name: string }[];
    if (columns.some((existing) => existing.name === 'reason_code')) {
      await queryRunner.query(`ALTER TABLE "step_stats" DROP COLUMN "reason_code"`);
    }
  }
}
