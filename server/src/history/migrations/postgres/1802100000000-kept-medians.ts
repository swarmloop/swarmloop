import type { MigrationInterface, QueryRunner } from 'typeorm';
import { refreshKeptMedians } from '../../kept-figures/units/kept-medians';

/**
 * The medians of a task and of an epic merged (their times, their spend in cents and the tasks inside an epic), kept beside the all-time totals so a read takes them and no read
 * goes over every merged run; and the index on the time a run is done, which the reads of a range go by.
 * The medians are worked out here once for the runs that exist.
 */
export class KeptMedians1802100000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "figure_totals" ADD COLUMN IF NOT EXISTS "task_median_ms" double precision`);
    await queryRunner.query(`ALTER TABLE "figure_totals" ADD COLUMN IF NOT EXISTS "epic_median_ms" double precision`);
    for (const column of ['task_median_cents', 'epic_median_cents', 'epic_median_tasks']) {
      await queryRunner.query(`ALTER TABLE "figure_totals" ADD COLUMN IF NOT EXISTS "${column}" double precision`);
    }
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_runs_done_at" ON "runs" ("done_at")`);
    await refreshKeptMedians(queryRunner.manager);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS "IDX_runs_done_at"');
    for (const column of ['epic_median_tasks', 'epic_median_cents', 'task_median_cents']) {
      await queryRunner.query(`ALTER TABLE "figure_totals" DROP COLUMN IF EXISTS "${column}"`);
    }
    await queryRunner.query(`ALTER TABLE "figure_totals" DROP COLUMN IF EXISTS "epic_median_ms"`);
    await queryRunner.query(`ALTER TABLE "figure_totals" DROP COLUMN IF EXISTS "task_median_ms"`);
  }
}
