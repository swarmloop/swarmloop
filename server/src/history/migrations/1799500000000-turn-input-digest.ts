import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A backlog planner turn stores the digest of the brief its agent started on, so the door can refuse a turn on the
 * input of the backlog's last finished turn. A turn saved before this column keeps null and is not compared.
 */
export class TurnInputDigest1799500000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    const existing = (await queryRunner.query(`PRAGMA table_info("backlog_turns")`)) as { name: string }[];
    if (!existing.some((column) => column.name === 'input_digest')) {
      await queryRunner.query(`ALTER TABLE "backlog_turns" ADD COLUMN "input_digest" text`);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "backlog_turns" DROP COLUMN "input_digest"`);
  }
}
