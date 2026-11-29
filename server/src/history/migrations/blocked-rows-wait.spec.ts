import 'reflect-metadata';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { boot, save } from '../../testing/runs.spec-helpers';
import { RunRepository } from '../runs/run.repository';
import { storedState } from '../run-state';
import { BlockedRowsWait1798200000000 } from './1798200000000-blocked-rows-wait';

type App = Awaited<ReturnType<typeof boot>>;

// One app serves every case: each case seeds a row of its own and reads only that row after the migration.
let root: string;
let app: App;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'swarmloop-blocked-rows-wait-'));
  app = await boot(root);
});

afterAll(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

const STARTED = '2026-01-02T03:04:05.000Z';
let counter = 0;

/** Seeds a row stored `blocked` with the state the five-state migration gave it, runs the migration and reads the row. */
async function after(seed: { state: string; code: string; openSince?: string; since?: string }) {
  const key = `blocked-${(counter += 1)}`;
  const run = await save(app.get(RunRepository), key, 'implement', 'blocked');
  const record = { code: seed.code, message: 'was stored', ...(seed.since ? { since: seed.since } : {}) };
  const db = app.get(DataSource);
  await db.query(`UPDATE runs SET state = ?, state_reason = ? WHERE id = ?`, [
    seed.state,
    JSON.stringify(record),
    run.id,
  ]);
  if (seed.openSince) {
    await db.query(`INSERT INTO run_waits (run_id, kind, code, started_at) VALUES (?, 'person', ?, ?)`, [
      run.id,
      seed.code,
      seed.openSince,
    ]);
  }
  const runner = db.createQueryRunner();
  try {
    await new BlockedRowsWait1798200000000().up(runner);
  } finally {
    await runner.release();
  }
  const row = (await app.get(RunRepository).findRun(key))!;
  return { status: row.status, reason: storedState(row).reason };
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
    expect(reason).toMatchObject({ code: 'SPEND_LIMIT', on: 'person', since: STARTED });
  });

  it('keeps the since a waiting record has', async () => {
    const { reason } = await after({ state: 'waiting', code: 'SPEND_LIMIT', openSince: STARTED, since: 'earlier' });
    expect(reason?.since).toBe('earlier');
  });

  it('stores a row with any other code failed', async () => {
    expect(await after({ state: 'failed', code: 'CHECK_FAILED' })).toMatchObject({ status: 'failed' });
  });
});
