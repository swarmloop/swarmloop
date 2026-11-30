import type { MigrationInterface, QueryRunner } from 'typeorm';

/** A backlog task carries the files it hands to its run, as a JSON list. A task stored before has none. A database that `synchronize` built has the column once the entity names it. */
export class BacklogTaskAttachments1798500000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    const columns = (await queryRunner.query(`PRAGMA table_info("backlog_tasks")`)) as { name: string }[];
    if (!columns.some((existing) => existing.name === 'attachments')) {
      await queryRunner.query(`ALTER TABLE "backlog_tasks" ADD COLUMN "attachments" text NOT NULL DEFAULT ('[]')`);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "backlog_tasks" DROP COLUMN "attachments"`);
  }
}
