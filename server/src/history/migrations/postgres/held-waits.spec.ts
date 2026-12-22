import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { migratedDatabase } from '../../../testing/postgres-database.spec-helpers';
import { HeldWaits1801000000000 } from './1801000000000-held-waits';

const HELD_CODES = [
  'GIT_RULES',
  'REBASE_CONFLICT',
  'PARENT_TREE_CONFLICT',
  'BRANCH_IN_USE',
  'BRANCH_DIVERGED',
  'CI_NOT_RUN',
  'TEST_FLAKY',
  'CI_LOG_UNAVAILABLE',
  'CI_TIMEOUT',
  'STALLED',
  'LOOP_LIMIT',
  'DID_NOT_FIT',
];
const SINCE = '2026-12-20T10:00:00.000Z';

async function insertRun(data: DataSource, key: string, state: string, stored: string): Promise<void> {
  await data.query(
    `INSERT INTO runs (key, status, current_step, runtime, code_host, created_at, updated_at, state, state_reason)
     VALUES ($1, $2, 'implement', 'claude', 'github', $3, $3, $4, $5)`,
    [key, state, SINCE, state, stored],
  );
}

function reasonOf(code: string, on: string): string {
  return JSON.stringify({ code, message: 'why', on, since: SINCE });
}

/** Each run's stored reason, read back as text so an unreadable one shows as it is. */
async function storedReasons(data: DataSource): Promise<Record<string, string | null>> {
  const rows: Array<{ key: string; state_reason: string | null }> = await data.query(
    'SELECT key, state_reason FROM runs',
  );
  return Object.fromEntries(rows.map((row) => [row.key, row.state_reason]));
}

async function migrate(data: DataSource): Promise<void> {
  const runner = data.createQueryRunner();
  await new HeldWaits1801000000000().up(runner);
  await runner.release();
}

describe('HeldWaits1801000000000', () => {
  it('moves the held codes to the planner and a blocked part to its run, and keeps every other field', async () => {
    const own = await migratedDatabase();
    const data = await new DataSource({ ...own.options }).initialize();
    try {
      for (const code of [...HELD_CODES, 'SUBTASK_BLOCKED']) {
        await insertRun(data, `waiting-${code}`, 'waiting', reasonOf(code, 'person'));
      }
      await migrate(data);
      const stored = await storedReasons(data);
      for (const code of HELD_CODES) {
        expect(JSON.parse(stored[`waiting-${code}`] ?? '')).toEqual({
          code,
          message: 'why',
          on: 'planner',
          since: SINCE,
        });
      }
      expect(JSON.parse(stored['waiting-SUBTASK_BLOCKED'] ?? '')).toMatchObject({ code: 'SUBTASK_BLOCKED', on: 'run' });
    } finally {
      await data.destroy();
      await own.close();
    }
  });

  it('keeps the person rows, a failed run, a row already on the planner and a reason that does not read', async () => {
    const own = await migratedDatabase();
    const data = await new DataSource({ ...own.options }).initialize();
    try {
      await insertRun(data, 'answers', 'waiting', reasonOf('NEEDS_ANSWERS', 'person'));
      await insertRun(data, 'unfixed', 'waiting', reasonOf('PIPELINE_UNFIXED', 'person'));
      await insertRun(data, 'limit', 'waiting', reasonOf('SPEND_LIMIT', 'person'));
      await insertRun(data, 'failed', 'failed', reasonOf('GIT_RULES', 'person'));
      await insertRun(data, 'planned', 'waiting', reasonOf('GIT_RULES', 'planner'));
      await insertRun(data, 'unreadable', 'waiting', 'not json');
      const before = await storedReasons(data);
      await migrate(data);
      expect(await storedReasons(data)).toEqual(before);
    } finally {
      await data.destroy();
      await own.close();
    }
  });

  it('changes nothing when it runs again', async () => {
    const own = await migratedDatabase();
    const data = await new DataSource({ ...own.options }).initialize();
    try {
      await insertRun(data, 'held', 'waiting', reasonOf('GIT_RULES', 'person'));
      await migrate(data);
      const once = await storedReasons(data);
      await migrate(data);
      expect(await storedReasons(data)).toEqual(once);
    } finally {
      await data.destroy();
      await own.close();
    }
  });
});
