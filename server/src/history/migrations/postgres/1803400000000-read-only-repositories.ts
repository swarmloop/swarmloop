import type { MigrationInterface, QueryRunner } from 'typeorm';

/** The names of a backlog's read-only repositories, as a JSON array; a name not in it is written. */
export class ReadOnlyRepositories1803400000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "backlogs" ADD COLUMN IF NOT EXISTS "read_only" text NOT NULL DEFAULT '[]'`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "backlogs" DROP COLUMN IF EXISTS "read_only"`);
  }
}
