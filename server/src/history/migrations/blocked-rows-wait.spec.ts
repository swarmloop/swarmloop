import 'reflect-metadata';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { BlockedRowsWait1798200000000 } from './1798200000000-blocked-rows-wait';
import { migrations } from './index';
import { insert, oldDatabaseOptions } from './migration-insert.spec-helpers';

// One database serves every case: each case seeds a row of its own and reads only that row after the migration.
let root: string;
let old: DataSource;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'swarmloop-blocked-rows-wait-'));
  old = new DataSource({
    ...oldDatabaseOptions(root),
    migrations: migrations.slice(0, migrations.indexOf(BlockedRowsWait1798200000000)),
  });
  await old.initialize();
});

afterAll(async () => {
  await old.destroy();
  await rm(root, { recursive: true, force: true });
});

const STARTED = '2026-01-02T03:04:05.000Z';
let counter = 0;

/** Seeds a row stored `blocked` with the state the five-state migration gave it, runs the migration and reads the row. */
async function after(seed: { state: string; code: string; openSince?: string; since?: string }) {
  counter += 1;
  const record = { code: seed.code, message: 'was stored', ...(seed.since ? { since: seed.since } : {}) };
  await insert(old, 'runs', {
    id: counter,
    key: `blocked-${counter}`,
    status: 'blocked',
    current_step: 'implement',
    state: seed.state,
    state_reason: JSON.stringify(record),
  });
  if (seed.openSince) {
    await old.query(`INSERT INTO run_waits (run_id, kind, code, started_at) VALUES (?, 'person', ?, ?)`, [
      counter,
      seed.code,
      seed.openSince,
    ]);
  }
  const runner = old.createQueryRunner();
  try {
    await new BlockedRowsWait1798200000000().up(runner);
  } finally {
    await runner.release();
  }
  const [row] = await old.query<{ status: string; state_reason: string }[]>(
    'SELECT status, state_reason FROM runs WHERE id = ?',
    [counter],
  );
  return { status: row?.status, reason: JSON.parse(row?.state_reason ?? '{}') as { code?: string; since?: string } };
}

describe('BlockedRowsWait1798200000000', () => {
  it('stores a stopped row stopped', async () => {
    expect(await after({ state: 'stopped', code: 'STOPPED' })).toMatchObject({ status: 'stopped' });
  });

  it('stores a skipped row done', async () => {
    expect(await after({ state: 'done', code: 'SKIPPED' })).toMatchObject({ status: 'done' });
  });

  it('stores a row whose code has a row in the table of waits waiting, with since from its open stretch', async () => {
    const { status, reason } = await after({ state: 'waiting', code: 'SPEND_LIMIT', openSince: STARTED });
    expect(status).toBe('waiting');
    expect(reason).toMatchObject({ code: 'SPEND_LIMIT', since: STARTED });
  });

  it('keeps the since a waiting record has', async () => {
    const { reason } = await after({ state: 'waiting', code: 'SPEND_LIMIT', openSince: STARTED, since: 'earlier' });
    expect(reason.since).toBe('earlier');
  });

  it('stores a row with any other code failed', async () => {
    expect(await after({ state: 'failed', code: 'CHECK_FAILED' })).toMatchObject({ status: 'failed' });
  });
});
