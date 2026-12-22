import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The waits a planner holds, and the child wait of a blocked part, moved to their own rows of the wait table. A stored
 * waiting reason keeps the `on` it was written with, so a reason stored as on `person` is rewritten to what its code
 * waits on now. The frozen codes are the ones of that table on the day of this migration; the rows of other codes stay.
 */
const ON_NOW: ReadonlyMap<string, string> = new Map([
  ['GIT_RULES', 'planner'],
  ['REBASE_CONFLICT', 'planner'],
  ['PARENT_TREE_CONFLICT', 'planner'],
  ['BRANCH_IN_USE', 'planner'],
  ['BRANCH_DIVERGED', 'planner'],
  ['CI_NOT_RUN', 'planner'],
  ['TEST_FLAKY', 'planner'],
  ['CI_LOG_UNAVAILABLE', 'planner'],
  ['CI_TIMEOUT', 'planner'],
  ['STALLED', 'planner'],
  ['LOOP_LIMIT', 'planner'],
  ['DID_NOT_FIT', 'planner'],
  ['SUBTASK_BLOCKED', 'run'],
]);

/** The stored reason read as a record with a code, or null when it does not parse. */
function readStored(text: string): (Record<string, unknown> & { code: string }) | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === 'object' && parsed !== null && typeof (parsed as { code?: unknown }).code === 'string'
      ? (parsed as Record<string, unknown> & { code: string })
      : null;
  } catch {
    return null;
  }
}

/** The new `on` of a waiting reason stored as on `person`, or null when it keeps it. */
function onNow(reason: Record<string, unknown> & { code: string }): string | null {
  return reason.on === 'person' ? (ON_NOW.get(reason.code) ?? null) : null;
}

export class HeldWaits1801000000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(
      `SELECT id, state_reason FROM runs WHERE state = 'waiting' AND state_reason IS NOT NULL`,
    )) as Array<{ id: string; state_reason: string }>;
    for (const row of rows) {
      const reason = readStored(row.state_reason);
      const on = reason ? onNow(reason) : null;
      if (!reason || on === null) continue;
      await queryRunner.query(`UPDATE runs SET state_reason = $1 WHERE id = $2`, [
        JSON.stringify({ ...reason, on }),
        row.id,
      ]);
    }
  }

  async down(): Promise<void> {
    // Empty on purpose: a reason stored as on `person` cannot be told from one written with `planner` or `run` after
    // this migration, so the old values are not restored.
  }
}
