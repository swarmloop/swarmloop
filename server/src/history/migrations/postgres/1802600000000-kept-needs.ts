import type { MigrationInterface, QueryRunner } from 'typeorm';

/** The kept need of each kind of work: its last peaks and CPU averages, one row for each repository, kind and name. */
export class KeptNeeds1802600000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE IF NOT EXISTS "kept_needs" (
      "id" serial PRIMARY KEY,
      "repository" varchar NOT NULL,
      "kind" varchar NOT NULL,
      "name" varchar NOT NULL,
      "peaks" jsonb NOT NULL DEFAULT '[]',
      "cpus" jsonb NOT NULL DEFAULT '[]',
      "updated_at" varchar NOT NULL
    )`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_kept_needs_key" ON "kept_needs" ("repository", "kind", "name")`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_kept_needs_key"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "kept_needs"`);
  }
}
