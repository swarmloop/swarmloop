import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A decision keeps who said it, its milestone and when it ended with why. The link lines the file chain wrote end here:
 * the link itself holds them, so they are not read as rules. Nothing is deleted.
 */
export class DecisionLife1803500000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "backlog_decisions" ADD COLUMN IF NOT EXISTS "milestone" integer`);
    await queryRunner.query(`ALTER TABLE "backlog_decisions" ADD COLUMN IF NOT EXISTS "said_by" text`);
    await queryRunner.query(`ALTER TABLE "backlog_decisions" ADD COLUMN IF NOT EXISTS "ended_at" text`);
    await queryRunner.query(`ALTER TABLE "backlog_decisions" ADD COLUMN IF NOT EXISTS "end_reason" text`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_backlog_decisions_holding" ON "backlog_decisions" ("backlog_id", "id")
         WHERE "ended_at" IS NULL AND "said_by" IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_backlog_decisions_old" ON "backlog_decisions" ("backlog_id", "id")
         WHERE "ended_at" IS NULL AND "said_by" IS NULL`,
    );
    await queryRunner.query(
      `UPDATE "backlog_decisions"
         SET "ended_at" = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
             "end_reason" = 'the link itself holds it'
         WHERE "ended_at" IS NULL AND "text" ~ '^[^ ]+ depends on [^ ]+: both change '`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_backlog_decisions_old"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_backlog_decisions_holding"`);
    await queryRunner.query(`ALTER TABLE "backlog_decisions" DROP COLUMN IF EXISTS "end_reason"`);
    await queryRunner.query(`ALTER TABLE "backlog_decisions" DROP COLUMN IF EXISTS "ended_at"`);
    await queryRunner.query(`ALTER TABLE "backlog_decisions" DROP COLUMN IF EXISTS "said_by"`);
    await queryRunner.query(`ALTER TABLE "backlog_decisions" DROP COLUMN IF EXISTS "milestone"`);
  }
}
