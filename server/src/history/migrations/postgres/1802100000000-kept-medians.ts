import type { MigrationInterface, QueryRunner } from 'typeorm';
import { refreshKeptMedians } from '../../kept-figures/units/kept-medians';
import { refreshSettledCounts } from '../../kept-figures/units/settled-counts';
import { refreshKeptMilestones } from '../../kept-figures/units/kept-milestones';

const MEDIANS = ['task_median_ms', 'epic_median_ms', 'task_median_cents', 'epic_median_cents', 'epic_median_tasks'];
const SETTLED_COUNTS = ['settled_merged', 'settled_skipped'];
const MILESTONE_SUMS = [
  'epic_micro',
  'epic_ms',
  'epic_timed',
  'subtask_count',
  'subtask_micro',
  'subtask_ms',
  'subtask_timed',
  'shape_epics',
  'shape_subtasks',
];

/**
 * The medians of a task and of an epic merged (their times, their spend in cents and the tasks inside an epic) and what
 * the units merged of each milestone come to, kept beside the totals so a read takes them and no read goes over every
 * merged run; the index on the time a run is done, which the reads of a range go by; and the indexes that find the first
 * start and the last merge of the settled tasks of a backlog, a milestone and a status with one seek each, and the one that finds
 * the latest merge of a backlog.
 * The settled counts of each milestone, and of each backlog's tasks of no milestone, are kept too. What is kept is worked out here once for the runs that exist.
 */
export class KeptMedians1802100000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    for (const column of MEDIANS) {
      await queryRunner.query(`ALTER TABLE "figure_totals" ADD COLUMN IF NOT EXISTS "${column}" double precision`);
    }
    for (const column of SETTLED_COUNTS) {
      await queryRunner.query(
        `ALTER TABLE "figure_totals" ADD COLUMN IF NOT EXISTS "${column}" integer NOT NULL DEFAULT 0`,
      );
    }
    for (const column of MILESTONE_SUMS) {
      await queryRunner.query(
        `ALTER TABLE "figure_totals" ADD COLUMN IF NOT EXISTS "${column}" double precision NOT NULL DEFAULT 0`,
      );
    }
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_runs_done_at" ON "runs" ("done_at")`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_runs_last_merge" ON "runs" ("backlog_id", "done_at") WHERE "task_status" = 'merged' AND "parent_run_id" IS NULL AND "done_at" IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_runs_settled_loose" ON "runs" ("backlog_id", "task_status", "created_at") WHERE "milestone_id" IS NULL AND "task_status" IN ('merged', 'skipped')`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_runs_settled_created" ON "runs" ("backlog_id", "milestone_id", "task_status", "created_at")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_runs_settled_done" ON "runs" ("backlog_id", "milestone_id", "task_status", "done_at")`,
    );
    await refreshKeptMedians(queryRunner.manager);
    await refreshSettledCounts(queryRunner.manager);
    const milestones = (await queryRunner.query(`SELECT id FROM backlog_milestones`)) as { id: number }[];
    await refreshKeptMilestones(
      queryRunner.manager,
      milestones.map(({ id }) => id),
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS "IDX_runs_settled_done"');
    await queryRunner.query('DROP INDEX IF EXISTS "IDX_runs_settled_loose"');
    await queryRunner.query('DROP INDEX IF EXISTS "IDX_runs_last_merge"');
    await queryRunner.query('DROP INDEX IF EXISTS "IDX_runs_settled_created"');
    await queryRunner.query('DROP INDEX IF EXISTS "IDX_runs_done_at"');
    for (const column of [...SETTLED_COUNTS, ...MILESTONE_SUMS, ...MEDIANS]) {
      await queryRunner.query(`ALTER TABLE "figure_totals" DROP COLUMN IF EXISTS "${column}"`);
    }
  }
}
