import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The repository a flaky finding was recorded for, so the checks report lists the flaky tests of its repository by one
 * indexed read. Every row so far is a finding of the checks step, whose project is its repository.
 */
export class FlakyRepository1802400000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE "flaky_tests" ADD COLUMN IF NOT EXISTS "repository" text');
    await queryRunner.query('UPDATE "flaky_tests" SET "repository" = "project" WHERE "repository" IS NULL');
    await queryRunner.query(
      'CREATE INDEX IF NOT EXISTS "IDX_flaky_tests_repository_created" ON "flaky_tests" ("repository", "created_at")',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS "IDX_flaky_tests_repository_created"');
    await queryRunner.query('ALTER TABLE "flaky_tests" DROP COLUMN IF EXISTS "repository"');
  }
}
