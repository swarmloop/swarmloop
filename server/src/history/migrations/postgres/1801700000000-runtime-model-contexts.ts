import type { MigrationInterface, QueryRunner } from 'typeorm';

/** The context window of each model of a runtime, read from the vendor's page by the daily refresh and kept with its prices. */
export class RuntimeModelContexts1801700000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "runtime_models" ADD COLUMN IF NOT EXISTS "contexts" text NOT NULL DEFAULT '{}'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "runtime_models" DROP COLUMN IF EXISTS "contexts"`);
  }
}
