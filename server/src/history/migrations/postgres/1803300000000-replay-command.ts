import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The command id of the last Replay that raised the run's generation. A Replay cut by a restart runs again with the same
 * id, so the generation counts it once: the bump sets this column in the same statement.
 */
export class ReplayCommand1803300000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "runs" ADD COLUMN IF NOT EXISTS "replay_command" text`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "runs" DROP COLUMN IF EXISTS "replay_command"`);
  }
}
