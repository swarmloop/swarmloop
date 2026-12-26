import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The indexes of two reads that scanned a growing table: the queued commands of a run, and the tail of a backlog's
 * decisions.
 */
export class ReadIndexes1801700000001 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_commands_run_state" ON "commands" ("run_id", "state")`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_backlog_decisions_backlog_id" ON "backlog_decisions" ("backlog_id", "id")`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS "IDX_backlog_decisions_backlog_id"');
    await queryRunner.query('DROP INDEX IF EXISTS "IDX_commands_run_state"');
  }
}
