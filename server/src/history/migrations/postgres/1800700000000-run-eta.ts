import type { MigrationInterface, QueryRunner } from 'typeorm';

/** A run keeps its own estimate as JSON text, worked out when it can change. A run that has none yet, or has ended, has null. */
export class RunEta1800700000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE "runs" ADD COLUMN "eta" text NULL');
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE "runs" DROP COLUMN "eta"');
  }
}
