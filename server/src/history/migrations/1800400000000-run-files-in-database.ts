import type { MigrationInterface, QueryRunner } from 'typeorm';

/** A step's launch count and agent session, a tool call's output and the server's own settings are rows, and a run records when its files were removed. A database that `synchronize` built has them once the entities name them. */
export class RunFilesInDatabase1800400000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "agent_steps" ("owner_key" varchar NOT NULL, "step" varchar NOT NULL, "launches" integer NOT NULL DEFAULT (0), "chat_id" varchar, "runtime" varchar, "model" varchar, "resumed" boolean, "completed" boolean, "kill_reason" varchar, "usd" float, "result_name" varchar, "updated_at" varchar NOT NULL, PRIMARY KEY ("owner_key", "step"))`,
    );
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "step_event_outputs" ("event_id" integer PRIMARY KEY NOT NULL, "text" text NOT NULL)`,
    );
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "server_settings" ("key" varchar PRIMARY KEY NOT NULL, "value" text NOT NULL)`,
    );
    const columns = (await queryRunner.query(`PRAGMA table_info("runs")`)) as { name: string }[];
    if (!columns.some((existing) => existing.name === 'files_removed_at')) {
      await queryRunner.query(`ALTER TABLE "runs" ADD COLUMN "files_removed_at" text`);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "runs" DROP COLUMN "files_removed_at"`);
    await queryRunner.query(`DROP TABLE "server_settings"`);
    await queryRunner.query(`DROP TABLE "step_event_outputs"`);
    await queryRunner.query(`DROP TABLE "agent_steps"`);
  }
}
