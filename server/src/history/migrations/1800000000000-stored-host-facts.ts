import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Prices and model lists per runtime, the remote repository list per host and login, and a checkout's origin are stored, so no reader asks the network or git for them. A database that `synchronize` built has them once the entities name them. */
export class StoredHostFacts1800000000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "runtime_models" ("runtime" varchar PRIMARY KEY NOT NULL, "prices" text NOT NULL DEFAULT ('{}'), "model_list" text NOT NULL DEFAULT (''), "refreshed_at" varchar, "tried_at" varchar, "failure" text)`,
    );
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "remote_lists" ("host" varchar NOT NULL, "login" varchar NOT NULL, "repositories" text NOT NULL DEFAULT ('[]'), "owners" text NOT NULL DEFAULT ('[]'), "refreshed_at" varchar, "tried_at" varchar, "failure" text, PRIMARY KEY ("host", "login"))`,
    );
    const columns = (await queryRunner.query(`PRAGMA table_info("checkouts")`)) as { name: string }[];
    if (!columns.some((existing) => existing.name === 'origin')) {
      await queryRunner.query(`ALTER TABLE "checkouts" ADD COLUMN "origin" text`);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "checkouts" DROP COLUMN "origin"`);
    await queryRunner.query(`DROP TABLE "remote_lists"`);
    await queryRunner.query(`DROP TABLE "runtime_models"`);
  }
}
