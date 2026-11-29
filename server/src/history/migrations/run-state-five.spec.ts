import 'reflect-metadata';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { boot, save } from '../../testing/runs.spec-helpers';
import { RunRepository } from '../runs/run.repository';
import { storedState } from '../run-state';
import { RunStateFive1798150000000 } from './1798150000000-run-state-five';

type App = Awaited<ReturnType<typeof boot>>;

// One app serves every case: each case seeds a row of its own and reads only that row after the migration.
let root: string;
let app: App;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'swarmloop-run-state-five-'));
  app = await boot(root);
});

afterAll(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

const reasonOf = (code: string, message = 'was stored') => JSON.stringify({ code, message });
const MERGED = JSON.stringify({ merged: {} });
const CLOSED = JSON.stringify({ closed: { repo: 'r', by: null, at: 'a' } });

interface Seed {
  status: string;
  /** The state column as it was stored before the migration. */
  state: string;
  stored?: string | null;
  mergeOutcome?: string | null;
}

let counter = 0;

/** Seeds a row the way an older writer stored it, runs the migration and reads the row through `storedState`. */
async function after(item: Seed) {
  const key = `five-${(counter += 1)}`;
  const run = await save(app.get(RunRepository), key, 'implement', item.status);
  await app
    .get(DataSource)
    .query(`UPDATE runs SET state = ?, state_reason = ?, merge_outcome = ? WHERE id = ?`, [
      item.state,
      item.stored ?? null,
      item.mergeOutcome ?? null,
      run.id,
    ]);
  const runner = app.get(DataSource).createQueryRunner();
  try {
    await new RunStateFive1798150000000().up(runner);
  } finally {
    await runner.release();
  }
  const { state, reason, outcome } = storedState((await app.get(RunRepository).findRun(key))!);
  return { state, code: reason?.code, on: reason?.on, outcome };
}

describe('RunStateFive1798150000000', () => {
  it.each([
    [
      { status: 'running', state: 'running' },
      { state: 'working', code: undefined, on: undefined, outcome: null },
    ],
    [
      { status: 'running', state: 'running', stored: reasonOf('AGENT_PLACE') },
      { state: 'waiting', code: 'AGENT_PLACE', on: 'place', outcome: null },
    ],
    [
      { status: 'running', state: 'recovering', stored: reasonOf('RECOVERING', '2026-01-01T00:00:00.000Z') },
      { state: 'working', code: 'RECOVERING', on: undefined, outcome: null },
    ],
    [
      { status: 'waiting', state: 'idle' },
      { state: 'waiting', code: undefined, on: undefined, outcome: null },
    ],
    [
      { status: 'waiting', state: 'waiting', stored: reasonOf('NEEDS_ANSWERS') },
      { state: 'waiting', code: 'NEEDS_ANSWERS', on: 'person', outcome: null },
    ],
    [
      { status: 'waiting', state: 'waiting', stored: reasonOf('RUNTIME_LIMIT') },
      { state: 'waiting', code: 'RUNTIME_LIMIT', on: 'outside', outcome: null },
    ],
    [
      { status: 'blocked', state: 'blocked', stored: reasonOf('SPEND_LIMIT') },
      { state: 'waiting', code: 'SPEND_LIMIT', on: 'person', outcome: null },
    ],
    [
      { status: 'blocked', state: 'blocked', stored: reasonOf('CHECK_FAILED') },
      { state: 'failed', code: 'CHECK_FAILED', on: undefined, outcome: null },
    ],
    [
      { status: 'blocked', state: 'blocked' },
      { state: 'failed', code: 'BLOCKED', on: undefined, outcome: null },
    ],
    [
      { status: 'blocked', state: 'stopped', stored: reasonOf('STOPPED') },
      { state: 'stopped', code: 'STOPPED', on: undefined, outcome: null },
    ],
    [
      { status: 'failed', state: 'failed' },
      { state: 'failed', code: undefined, on: undefined, outcome: null },
    ],
    [
      { status: 'blocked', state: 'skipped', stored: reasonOf('SKIPPED') },
      { state: 'done', code: 'SKIPPED', on: undefined, outcome: 'skipped' },
    ],
    [
      { status: 'done', state: 'done' },
      { state: 'waiting', code: 'READY_TO_MERGE', on: 'merge', outcome: null },
    ],
    [
      { status: 'done', state: 'merged', mergeOutcome: MERGED },
      { state: 'done', code: undefined, on: undefined, outcome: 'merged' },
    ],
    [
      { status: 'done', state: 'closed', mergeOutcome: CLOSED },
      { state: 'done', code: undefined, on: undefined, outcome: 'closed' },
    ],
  ] as [Seed, object][])('reads the row %j as the five states', async (seed, expected) => {
    expect(await after(seed)).toEqual(expected);
  });
});
