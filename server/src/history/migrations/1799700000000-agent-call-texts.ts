import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The prompt and answer of a call leave its row for `agent_exchange_texts`, keyed by the call's id, so a sum over the
 * calls reads small rows and no page loads texts nobody opened. A call with neither text gets no row. A database that
 * `synchronize` built has no old columns and keeps its rows as they are. It rewrites the log and frees its pages, so
 * it deletes data: the server compacts the database once after it.
 */
export class AgentCallTexts1799700000000 implements MigrationInterface {
  readonly deletesData = true;

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "agent_exchange_texts" (
        "id" integer PRIMARY KEY NOT NULL,
        "request_text" text NOT NULL,
        "response_text" text NOT NULL
      )`,
    );
    const columns = (await queryRunner.query(`PRAGMA table_info("agent_exchanges")`)) as { name: string }[];
    if (!columns.some((column) => column.name === 'request_text')) {
      return;
    }
    await queryRunner.query(
      `INSERT OR IGNORE INTO "agent_exchange_texts" ("id", "request_text", "response_text")
       SELECT "id", "request_text", "response_text" FROM "agent_exchanges"
       WHERE "request_text" <> '' OR "response_text" <> ''`,
    );
    await queryRunner.query(`ALTER TABLE "agent_exchanges" DROP COLUMN "request_text"`);
    await queryRunner.query(`ALTER TABLE "agent_exchanges" DROP COLUMN "response_text"`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "agent_exchanges" ADD COLUMN "request_text" text NOT NULL DEFAULT ''`);
    await queryRunner.query(`ALTER TABLE "agent_exchanges" ADD COLUMN "response_text" text NOT NULL DEFAULT ''`);
    await queryRunner.query(
      `UPDATE "agent_exchanges" SET
         "request_text" = COALESCE((SELECT "request_text" FROM "agent_exchange_texts" WHERE "id" = "agent_exchanges"."id"), ''),
         "response_text" = COALESCE((SELECT "response_text" FROM "agent_exchange_texts" WHERE "id" = "agent_exchanges"."id"), '')`,
    );
    await queryRunner.query(`DROP TABLE "agent_exchange_texts"`);
  }
}
