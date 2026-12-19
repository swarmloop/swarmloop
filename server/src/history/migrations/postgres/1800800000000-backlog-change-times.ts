import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A backlog keeps when it last changed and when its newest message was written, so the list reads them off its row.
 * They are filled once from what the list worked out before: the newest of the backlog, its runs and its milestones, and the newest message.
 */
export class BacklogChangeTimes1800800000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE "backlogs" ADD COLUMN "changed_at" text NULL');
    await queryRunner.query('ALTER TABLE "backlogs" ADD COLUMN "last_message_at" text NULL');
    await queryRunner.query(
      `UPDATE "backlogs" SET
         "changed_at" = GREATEST(
           "created_at",
           COALESCE((SELECT MAX(run.updated_at) FROM runs run WHERE run.backlog_id = backlogs.id), ''),
           COALESCE((SELECT MAX(milestone.created_at) FROM backlog_milestones milestone WHERE milestone.backlog_id = backlogs.id), '')
         ),
         "last_message_at" = (SELECT MAX(message.created_at) FROM backlog_messages message WHERE message.backlog_id = backlogs.id)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE "backlogs" DROP COLUMN "last_message_at"');
    await queryRunner.query('ALTER TABLE "backlogs" DROP COLUMN "changed_at"');
  }
}
