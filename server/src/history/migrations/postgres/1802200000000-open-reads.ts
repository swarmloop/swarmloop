import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Each index of a read of what is still open, with its table, its columns and the condition of the rows it holds. */
const OPEN_INDEXES: { name: string; table: string; columns: string; where: string }[] = [
  {
    name: 'IDX_backlog_events_waiting',
    table: 'backlog_events',
    columns: '"backlog_id"',
    where: `"turn" IS NULL AND "kind" <> 'action'`,
  },
  {
    name: 'IDX_backlog_events_main',
    table: 'backlog_events',
    columns: '"backlog_id", "id"',
    where: `"kind" IN ('main-red', 'main-green')`,
  },
  {
    name: 'IDX_backlog_messages_waiting',
    table: 'backlog_messages',
    columns: '"backlog_id"',
    where: `"turn" IS NULL AND "author" = 'person'`,
  },
  {
    name: 'IDX_backlog_turns_open',
    table: 'backlog_turns',
    columns: '"backlog_id", "turn_key"',
    where: `"status" <> 'done'`,
  },
  { name: 'IDX_commands_accepted', table: 'commands', columns: '"created_at"', where: `"state" = 'accepted'` },
  { name: 'IDX_commands_executing', table: 'commands', columns: '"created_at"', where: `"state" = 'executing'` },
  {
    name: 'IDX_commands_stops',
    table: 'commands',
    columns: '"run_id"',
    where: `"type" = 'stop' AND "state" IN ('accepted', 'executing')`,
  },
  {
    name: 'IDX_documents_stop_cleanup',
    table: 'documents',
    columns: '"run_id", "id"',
    where: `"kind" = 'stop_cleanup'`,
  },
];

/**
 * The partial indexes of the reads of a pass that look only at what is still open: the items no turn has taken, the
 * turns not done, the commands accepted or executing, a stop, the newest main events and the stop clean-up documents.
 * Each holds only those rows, so a seek reads the same blocks however much closed history is stored.
 */
export class OpenReads1802200000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    for (const { name, table, columns, where } of OPEN_INDEXES) {
      await queryRunner.query(`CREATE INDEX IF NOT EXISTS "${name}" ON "${table}" (${columns}) WHERE ${where}`);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    for (const { name } of [...OPEN_INDEXES].reverse()) {
      await queryRunner.query(`DROP INDEX IF EXISTS "${name}"`);
    }
  }
}
