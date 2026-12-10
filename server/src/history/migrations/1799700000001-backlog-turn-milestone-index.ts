import type { MigrationInterface, QueryRunner } from 'typeorm';

/** The planner's spend per milestone sums the turns of one backlog by milestone; the index answers it without reading the turns' large texts. */
export class BacklogTurnMilestoneIndex1799700000001 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'CREATE INDEX IF NOT EXISTS "IDX_backlog_turns_backlog_milestone_usd" ON "backlog_turns" ("backlog_id", "milestone_id", "usd")',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS "IDX_backlog_turns_backlog_milestone_usd"');
  }
}
