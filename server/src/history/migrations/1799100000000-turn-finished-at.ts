import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A backlog planner turn stores when its last launch ended, so the statistics count its spend at that time. A turn
 * saved before this column keeps null and counts at its creation time.
 */
export class TurnFinishedAt1799100000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    const existing = (await queryRunner.query(`PRAGMA table_info("backlog_turns")`)) as { name: string }[];
    if (!existing.some((column) => column.name === 'finished_at')) {
      await queryRunner.query(`ALTER TABLE "backlog_turns" ADD COLUMN "finished_at" text`);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "backlog_turns" DROP COLUMN "finished_at"`);
  }
}
