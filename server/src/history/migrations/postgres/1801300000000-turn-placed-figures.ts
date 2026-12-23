import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * What a planner turn has put in its quarter row: its usd and tokens as its last finish wrote them. A finish takes
 * this out and puts the turn's current spend in, so a turn that runs again moves its figures whatever the call log
 * added to its row since. A turn that ended before has put in its whole spend, as the one-time fill of the kept figures
 * did; a turn still running or waiting has put in none.
 */
export class TurnPlacedFigures1801300000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "backlog_turns" ADD COLUMN IF NOT EXISTS "placed_usd" double precision NOT NULL DEFAULT 0`,
    );
    await queryRunner.query(
      `ALTER TABLE "backlog_turns" ADD COLUMN IF NOT EXISTS "placed_tokens_in" integer NOT NULL DEFAULT 0`,
    );
    await queryRunner.query(
      `ALTER TABLE "backlog_turns" ADD COLUMN IF NOT EXISTS "placed_tokens_out" integer NOT NULL DEFAULT 0`,
    );
    await queryRunner.query(
      `UPDATE "backlog_turns" SET placed_usd = usd, placed_tokens_in = tokens_in, placed_tokens_out = tokens_out
       WHERE NOT (finished_at IS NULL AND status IN ('running', 'waiting'))`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    for (const column of ['placed_usd', 'placed_tokens_in', 'placed_tokens_out']) {
      await queryRunner.query(`ALTER TABLE "backlog_turns" DROP COLUMN IF EXISTS "${column}"`);
    }
  }
}
