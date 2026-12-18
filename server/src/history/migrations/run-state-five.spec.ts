import 'reflect-metadata';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { RunStateFive1798150000000 } from './1798150000000-run-state-five';
import { migrations } from './index';
import { insert, oldDatabaseOptions } from './migration-insert.spec-helpers';

let root: string;
let old: DataSource;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'swarmloop-run-state-five-'));
  old = new DataSource({
    ...oldDatabaseOptions(root),
    migrations: migrations.slice(0, migrations.indexOf(RunStateFive1798150000000)),
  });
  await old.initialize();
});

afterAll(async () => {
  await old.destroy();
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

/** Seeds a row the way an older writer stored it, runs the migration and reads the row's stored columns. */
async function after(item: Seed) {
  counter += 1;
  await insert(old, 'runs', {
    id: counter,
    key: `five-${counter}`,
    status: item.status,
    current_step: 'implement',
    state: item.state,
    state_reason: item.stored ?? null,
    merge_outcome: item.mergeOutcome ?? null,
  });
  const runner = old.createQueryRunner();
  try {
    await new RunStateFive1798150000000().up(runner);
  } finally {
    await runner.release();
  }
  const [row] = await old.query<{ state: string; state_reason: string | null }[]>(
    'SELECT state, state_reason FROM runs WHERE id = ?',
    [counter],
  );
  const reason = row?.state_reason ? (JSON.parse(row.state_reason) as { code?: string; on?: string }) : null;
  return { state: row.state, code: reason?.code, on: reason?.on };
}

describe('RunStateFive1798150000000', () => {
  it.each([
    [
      { status: 'running', state: 'running' },
      { state: 'working', code: undefined, on: undefined },
    ],
    [
      { status: 'running', state: 'running', stored: reasonOf('AGENT_PLACE') },
      { state: 'waiting', code: 'AGENT_PLACE', on: 'place' },
    ],
    [
      { status: 'running', state: 'recovering', stored: reasonOf('RECOVERING', '2026-01-01T00:00:00.000Z') },
      { state: 'working', code: 'RECOVERING', on: undefined },
    ],
    [
      { status: 'waiting', state: 'idle' },
      { state: 'waiting', code: undefined, on: undefined },
    ],
    [
      { status: 'waiting', state: 'waiting', stored: reasonOf('NEEDS_ANSWERS') },
      { state: 'waiting', code: 'NEEDS_ANSWERS', on: 'person' },
    ],
    [
      { status: 'waiting', state: 'waiting', stored: reasonOf('RUNTIME_LIMIT') },
      { state: 'waiting', code: 'RUNTIME_LIMIT', on: 'outside' },
    ],
    [
      { status: 'blocked', state: 'blocked', stored: reasonOf('SPEND_LIMIT') },
      { state: 'waiting', code: 'SPEND_LIMIT', on: 'person' },
    ],
    [
      { status: 'blocked', state: 'blocked', stored: reasonOf('CHECK_FAILED') },
      { state: 'failed', code: 'CHECK_FAILED', on: undefined },
    ],
    [
      { status: 'blocked', state: 'blocked' },
      { state: 'failed', code: 'BLOCKED', on: undefined },
    ],
    [
      { status: 'blocked', state: 'stopped', stored: reasonOf('STOPPED') },
      { state: 'stopped', code: 'STOPPED', on: undefined },
    ],
    [
      { status: 'failed', state: 'failed' },
      { state: 'failed', code: undefined, on: undefined },
    ],
    [
      { status: 'blocked', state: 'skipped', stored: reasonOf('SKIPPED') },
      { state: 'done', code: 'SKIPPED', on: undefined },
    ],
    [
      { status: 'done', state: 'done' },
      { state: 'waiting', code: 'READY_TO_MERGE', on: 'merge' },
    ],
    [
      { status: 'done', state: 'merged', mergeOutcome: MERGED },
      { state: 'done', code: undefined, on: undefined },
    ],
    [
      { status: 'done', state: 'closed', mergeOutcome: CLOSED },
      { state: 'done', code: undefined, on: undefined },
    ],
  ] as [Seed, object][])('reads the row %j as the five states', async (seed, expected) => {
    expect(await after(seed)).toEqual(expected);
  });

  it('keeps the merge outcome of a done row, which tells a merged one from a closed one', async () => {
    const before = counter;
    await after({ status: 'done', state: 'merged', mergeOutcome: MERGED });
    await after({ status: 'done', state: 'closed', mergeOutcome: CLOSED });
    const rows = await old.query<{ state: string; merge_outcome: string }[]>(
      'SELECT state, merge_outcome FROM runs WHERE id > ? ORDER BY id',
      [before],
    );
    expect(rows).toEqual([
      { state: 'done', merge_outcome: MERGED },
      { state: 'done', merge_outcome: CLOSED },
    ]);
  });
});
