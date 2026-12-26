import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Which works a run's claimed step: its own agent or the server's split pass over its parts; the place count reads it. */
export class RunRunner1802400000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "runs" ADD COLUMN IF NOT EXISTS "runner" text NOT NULL DEFAULT 'agent'`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "runs" DROP COLUMN IF EXISTS "runner"`);
  }
}
