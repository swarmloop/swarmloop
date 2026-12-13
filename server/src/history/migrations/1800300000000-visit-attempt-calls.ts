import type { MigrationInterface, QueryRunner } from 'typeorm';
import { holdAttemptCalls, writeVisitSums } from '../kept-figures/visit-sums';

/**
 * A visit holds every call of its attempt: the call rows of an attempt that no visit held are linked to it, and
 * each visit's money, tokens and report time are written from the call rows it holds.
 */
export class VisitAttemptCalls1800300000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    const columns = (await queryRunner.query(`PRAGMA table_info("step_stats")`)) as { name: string }[];
    if (!columns.some((existing) => existing.name === 'report_ms')) {
      await queryRunner.query(`ALTER TABLE "step_stats" ADD COLUMN "report_ms" integer NOT NULL DEFAULT (0)`);
    }
    await holdAttemptCalls(queryRunner.manager, 'all');
    await writeVisitSums(queryRunner.manager, 'all');
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "step_stats" DROP COLUMN "report_ms"`);
  }
}
