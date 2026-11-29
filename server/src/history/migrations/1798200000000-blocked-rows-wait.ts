import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A run still stored with the status `blocked` gets the status its state says: stopped, done, waiting or failed. The
 * state column was set by the five-state migration and by every write since, from the table of waits, so a stopped
 * run (STOPPED), a skipped run (SKIPPED), a run whose code has a row (a wait) and any other run (failed) are already
 * told apart there. A waiting run's record gets `since`, the start of its open stretch in `run_waits`. No row is deleted.
 */

interface Row {
  id: number;
  state: string;
  state_reason: string | null;
}

const STATUS_OF_STATE: Readonly<Record<string, string>> = {
  stopped: 'stopped',
  done: 'done',
  waiting: 'waiting',
  failed: 'failed',
};

/** The record with `since` set to `startedAt` unless it has one. Null when it needs no change. */
function withSince(stored: string | null, startedAt: string | null): string | null {
  if (!stored || !startedAt) return null;
  try {
    const record = JSON.parse(stored) as { since?: unknown } & Record<string, unknown>;
    return typeof record.since === 'string' ? null : JSON.stringify({ ...record, since: startedAt });
  } catch {
    return null;
  }
}

export class BlockedRowsWait1798200000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    const blocked = (await queryRunner.query(
      `SELECT id, state, state_reason FROM runs WHERE status = 'blocked'`,
    )) as Row[];
    for (const row of blocked) {
      await queryRunner.query(`UPDATE runs SET status = ? WHERE id = ?`, [
        STATUS_OF_STATE[row.state] ?? 'failed',
        row.id,
      ]);
    }
    const waiting = (await queryRunner.query(
      `SELECT id, state, state_reason FROM runs WHERE state = 'waiting' AND state_reason IS NOT NULL`,
    )) as Row[];
    for (const row of waiting) {
      const [open] = (await queryRunner.query(
        `SELECT started_at FROM run_waits WHERE run_id = ? AND ended_at IS NULL ORDER BY id DESC LIMIT 1`,
        [row.id],
      )) as { started_at: string }[];
      const stored = withSince(row.state_reason, open?.started_at ?? null);
      if (stored) await queryRunner.query(`UPDATE runs SET state_reason = ? WHERE id = ?`, [stored, row.id]);
    }
  }

  async down(): Promise<void> {
    // A row read here cannot be told apart from one that stored the same status, so nothing is restored.
  }
}
