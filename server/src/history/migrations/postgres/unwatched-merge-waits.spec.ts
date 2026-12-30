import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { migratedDatabase } from '../../../testing/postgres-database.spec-helpers';
import { UnwatchedMergeWaits1803600000000 } from './1803600000000-unwatched-merge-waits';

const SINCE = '2026-12-20T10:00:00.000Z';
const READY = JSON.stringify({ code: 'READY_TO_MERGE', message: 'Ready to merge', on: 'merge', since: SINCE });
const MERGED = JSON.stringify({ merged: {} });

interface RunRow {
  status: string;
  state: string;
  reason: string | null;
  mergeOutcome?: string | null;
  parentId?: number | null;
}

async function insertRun(data: DataSource, key: string, row: RunRow): Promise<number> {
  const inserted: Array<{ id: string }> = await data.query(
    `INSERT INTO runs (key, status, current_step, runtime, code_host, created_at, updated_at, state, state_reason, merge_outcome, parent_run_id)
     VALUES ($1, $2, 'implement', 'claude', 'github', $3, $3, $4, $5, $6, $7) RETURNING id`,
    [key, row.status, SINCE, row.state, row.reason, row.mergeOutcome ?? null, row.parentId ?? null],
  );
  return Number(inserted[0].id);
}

/** A merge request document of the run, which the merge watch reads. */
async function insertMergeRequest(data: DataSource, runId: number): Promise<void> {
  await data.query(
    `INSERT INTO documents (run_id, step_stat_id, kind, attempt, body, path, created_at)
     VALUES ($1, 0, 'merge_request', 0, '', '', $2)`,
    [runId, SINCE],
  );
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
  await new UnwatchedMergeWaits1803600000000().up(runner);
  await runner.release();
}

describe('UnwatchedMergeWaits1803600000000', () => {
  it('flags only a top-level merge wait with no merge request, and leaves every other run as it is', async () => {
    const own = await migratedDatabase();
    const data = await new DataSource({ ...own.options }).initialize();
    try {
      await insertRun(data, 'no-request', { status: 'done', state: 'waiting', reason: READY });
      const watched = await insertRun(data, 'watched', { status: 'done', state: 'waiting', reason: READY });
      await insertMergeRequest(data, watched);
      const epic = await insertRun(data, 'epic', { status: 'running', state: 'working', reason: null });
      await insertRun(data, 'part', { status: 'done', state: 'waiting', reason: READY, parentId: epic });
      await insertRun(data, 'merged', { status: 'done', state: 'done', reason: null, mergeOutcome: MERGED });
      await insertRun(data, 'gave-up', {
        status: 'done',
        state: 'waiting',
        reason: JSON.stringify({ code: 'MERGE_WATCH_STOPPED', message: 'x', on: 'merge', since: SINCE }),
      });
      await insertRun(data, 'answers', {
        status: 'waiting',
        state: 'waiting',
        reason: JSON.stringify({ code: 'NEEDS_ANSWERS', message: 'x', on: 'person', since: SINCE }),
      });
      const before = await storedReasons(data);
      await migrate(data);
      const after = await storedReasons(data);
      expect(JSON.parse(after['no-request'] ?? '')).toEqual({
        code: 'READY_TO_MERGE',
        message: 'Ready to merge',
        on: 'merge',
        since: SINCE,
        unwatched: true,
      });
      expect({ ...after, 'no-request': before['no-request'] }).toEqual(before);
    } finally {
      await data.destroy();
      await own.close();
    }
  });

  it('changes nothing when it runs again', async () => {
    const own = await migratedDatabase();
    const data = await new DataSource({ ...own.options }).initialize();
    try {
      await insertRun(data, 'no-request', { status: 'done', state: 'waiting', reason: READY });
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
