import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A backlog keeps the highest milestone number it ever gave, so the number of a deleted milestone never comes back.
 * The first claim lifts it to the highest number the backlog holds, so a backlog that exists is right from the start.
 */
export class MilestoneNumbers1802700000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE "backlogs" ADD COLUMN "last_milestone_number" bigint NOT NULL DEFAULT 0');
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE "backlogs" DROP COLUMN "last_milestone_number"');
  }
}
