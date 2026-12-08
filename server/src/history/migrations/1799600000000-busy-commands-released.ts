import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A command refused as already running now frees its idempotency key, so the same event sent again runs. The refusals
 * stored before that keep their key and would be replayed for ever: this frees their keys once. It is a repair of stored
 * data, read from the stored text of the refusal; product code matches no text.
 */
export class BusyCommandsReleased1799600000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "commands" SET "idempotency_key" = NULL
       WHERE "state" = 'failed' AND "idempotency_key" IS NOT NULL
       AND json_extract("result", '$.error.message') LIKE '% is already running'`,
    );
  }

  async down(): Promise<void> {
    // A freed key cannot be given back: the refusal that held it was meant to be sent again.
  }
}
