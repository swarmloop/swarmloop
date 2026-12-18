import 'reflect-metadata';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { InterruptedCheckRows1795900000000 } from './1795900000000-interrupted-check-rows';
import { migrations } from './index';
import { insert, oldDatabaseOptions } from './migration-insert.spec-helpers';

// One database serves every case: each case seeds a run and attempts of its own and reads only that run.
let root: string;
let old: DataSource;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'swarmloop-check-rows-'));
  old = new DataSource({
    ...oldDatabaseOptions(root),
    migrations: migrations.slice(0, migrations.indexOf(InterruptedCheckRows1795900000000)),
  });
  await old.initialize();
});

afterAll(async () => {
  await old.destroy();
  await rm(root, { recursive: true, force: true });
});

const STARTED = '2026-01-01T00:00:00.000Z';
const FINISHED = '2026-01-01T00:05:00.000Z';
let runs = 0;

async function seedRun(values: Record<string, string> = {}): Promise<number> {
  runs += 1;
  await insert(old, 'runs', { id: runs, key: `proj-${runs}`, status: 'waiting', current_step: 'checks', ...values });
  return runs;
}

async function row(runId: number, attemptId: string, status: string, endedAt: string | null = null) {
  await insert(old, 'check_commands', {
    run_id: runId,
    attempt_id: attemptId,
    repo: 'demo',
    command: 'npm test',
    command_index: 0,
    status,
    started_at: STARTED,
    ended_at: endedAt,
    exit_code: endedAt ? 1 : null,
  });
}

async function migrate(): Promise<void> {
  const runner = old.createQueryRunner();
  try {
    await new InterruptedCheckRows1795900000000().up(runner);
  } finally {
    await runner.release();
  }
}

const rowsOf = async (runId: number) =>
  (
    await old.query<{ status: string; exit_code: number | null; ended_at: string | null }[]>(
      'SELECT status, exit_code, ended_at FROM check_commands WHERE run_id = ? ORDER BY id',
      [runId],
    )
  ).map((item) => [item.status, item.exit_code, item.ended_at]);

describe('InterruptedCheckRows migration', () => {
  it('ends an open row of an ended attempt at the finish of that visit', async () => {
    const run = await seedRun();
    await insert(old, 'step_stats', { run_id: run, step: 'checks', attempt_id: 'att-1', finished_at: FINISHED });
    await row(run, 'att-1', 'running');
    await row(run, 'att-1', 'waiting');
    await migrate();
    expect(await rowsOf(run)).toEqual([
      ['interrupted', null, FINISHED],
      ['interrupted', null, FINISHED],
    ]);
  });

  it('ends an open row of an attempt with no visit at its own start, never at the time of the migration', async () => {
    const run = await seedRun();
    await row(run, 'att-none', 'running');
    await migrate();
    expect(await rowsOf(run)).toEqual([['interrupted', null, STARTED]]);
  });

  it('leaves passed, failed and skipped rows as they are', async () => {
    const run = await seedRun();
    await row(run, 'att-1', 'passed', '2026-01-01T00:01:00.000Z');
    await row(run, 'att-1', 'failed', '2026-01-01T00:02:00.000Z');
    await row(run, 'att-1', 'skipped');
    await migrate();
    expect(await rowsOf(run)).toEqual([
      ['passed', 1, '2026-01-01T00:01:00.000Z'],
      ['failed', 1, '2026-01-01T00:02:00.000Z'],
      ['skipped', null, null],
    ]);
  });

  it('leaves the rows of the active attempt of a run to the settler', async () => {
    const run = await seedRun({ active_attempt: 'att-active' });
    await row(run, 'att-active', 'running');
    await migrate();
    expect(await rowsOf(run)).toEqual([['running', null, null]]);
  });
});
