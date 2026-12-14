import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { GuardedDataSource } from '../database/guarded-data-source';
import { historyDatabaseOptions } from '../history.module';
import { VisitAttemptCalls1800300000000 } from './1800300000000-visit-attempt-calls';
import { KeptFigures1800300000001 } from './1800300000001-kept-figures';
import { KEPT_RUN_FIELDS, RunEntity } from '../runs/run.entity';
import { migrations } from './index';
import { insert, type Row } from './migration-insert.spec-helpers';

const AT = '2026-12-01T10:00:00.000Z';

async function call(dataSource: DataSource, values: Row) {
  await insert(dataSource, 'agent_exchanges', { chat_id: 'chat', ...values });
}

async function seedOldDatabase(directory: string): Promise<void> {
  const old = new DataSource({
    ...historyDatabaseOptions(directory),
    migrations: migrations.slice(0, migrations.indexOf(VisitAttemptCalls1800300000000)),
  });
  await old.initialize();
  try {
    await insert(old, 'backlogs', { id: 1, name: 'main' });
    await insert(old, 'runs', { id: 1, key: 'run-a' });
    await insert(old, 'runs', { id: 2, key: 'run-b' });
    // Run A: a visit with a call it holds, one of its attempt that no visit held, and a ping of the attempt.
    const visit = { run_id: 1, runtime: 'claude', effort: 'high', status: 'done', duration_ms: 1000 };
    await insert(old, 'step_stats', {
      ...visit,
      id: 1,
      step: 'implement',
      attempt_id: 'attempt-1',
      cpu_peak: 40,
      mem_peak: 500,
      step_started_at: AT,
      started_at: AT,
      finished_at: '2026-12-01T10:00:01.000Z',
    });
    await call(old, {
      step_stat_id: 1,
      run_key: 'run-a',
      attempt_id: 'attempt-1',
      own_usd: 1,
      input_tokens: 10,
      output_tokens: 5,
    });
    await call(old, {
      step_stat_id: 0,
      run_key: 'run-a',
      attempt_id: 'attempt-1',
      own_usd: 2,
      input_tokens: 20,
      cache_read_tokens: 3,
      output_tokens: 1,
    });
    await call(old, {
      step_stat_id: 0,
      run_key: 'run-a',
      attempt_id: 'attempt-1',
      kind: 'ping',
      due_at: AT,
      own_usd: 0.5,
      input_tokens: 1,
    });
    // Run A: a code-review visit with a helper and a non-helper call.
    await insert(old, 'step_stats', {
      ...visit,
      id: 2,
      step: 'code-review',
      attempt_id: 'attempt-2',
      cpu_peak: 70,
      mem_peak: 300,
      step_started_at: '2026-12-01T10:05:00.000Z',
      started_at: '2026-12-01T10:05:00.000Z',
      finished_at: '2026-12-01T10:05:01.000Z',
    });
    // A reviewer of the same wave: the code-review visit counts as its slowest reviewer plus the report.
    await insert(old, 'step_stats', {
      ...visit,
      id: 3,
      step: 'code-review-1',
      attempt_id: 'attempt-3',
      duration_ms: 800,
      step_started_at: '2026-12-01T10:05:00.000Z',
      started_at: '2026-12-01T10:05:00.000Z',
      finished_at: '2026-12-01T10:05:01.000Z',
    });
    await call(old, {
      step_stat_id: 2,
      run_key: 'run-a',
      attempt_id: 'attempt-2',
      own_usd: 0.25,
      duration_ms: 700,
      output_tokens: 2,
    });
    await call(old, {
      step_stat_id: 2,
      run_key: 'run-a',
      attempt_id: 'attempt-2',
      kind: 'helper',
      own_usd: 0.1,
      duration_ms: 300,
    });
    for (const [counter, attempt] of [
      ['implement', 1],
      ['checks', 2],
      ['merge-watch', 1],
      ['stall', 1],
    ] as const) {
      await insert(old, 'loop_events', { run_id: 1, counter, attempt, reason: 'x', created_at: AT });
    }
    // Run B has nothing but a loop row of a non-return counter.
    await insert(old, 'loop_events', { run_id: 2, counter: 'rebase', attempt: 1, reason: 'x', created_at: AT });
    // A planner turn with two calls.
    await insert(old, 'backlog_turns', {
      backlog_id: 1,
      turn_key: 'turn-1',
      status: 'applied',
      runtime: 'claude',
      model: 'opus',
      usd: 99,
      created_at: AT,
    });
    await call(old, { turn_key: 'turn-1', own_usd: 0.4, input_tokens: 4, cache_write_tokens: 1, output_tokens: 2 });
    await call(old, { turn_key: 'turn-1', own_usd: 0.6, input_tokens: 6, output_tokens: 3 });
  } finally {
    await old.destroy();
  }
}

describe('kept figures migrations', () => {
  let directory: string;
  let dataSource: DataSource;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'swarmloop-kept-figures-'));
    await seedOldDatabase(directory);
    dataSource = await new GuardedDataSource(historyDatabaseOptions(directory)).initialize();
  });

  afterAll(async () => {
    await dataSource.destroy();
    rmSync(directory, { recursive: true, force: true });
  });

  const query = <T = Row>(sql: string): Promise<T[]> => dataSource.query(sql);

  it('keeps each run its money, tokens, peaks and returns', async () => {
    const [a, b] = await query('SELECT spent_usd, tokens, cpu_peak, mem_peak, returns FROM runs ORDER BY id');
    expect(a).toEqual({
      spent_usd: 3.85,
      tokens: 10 + 5 + 20 + 3 + 1 + 1 + 2,
      cpu_peak: 70,
      mem_peak: 500,
      returns: 2,
    });
    expect(b).toEqual({ spent_usd: 0, tokens: 0, cpu_peak: 0, mem_peak: 0, returns: 0 });
  });

  it('keeps each run its active time by the one rule', async () => {
    const [a, b] = await query<{ active_ms: number }>('SELECT active_ms FROM runs ORDER BY id');
    // implement 1000 + code-review max(1000, reviewer 800 + report 700).
    expect(a?.active_ms).toBe(2500);
    expect(b?.active_ms).toBe(0);
  });

  it('keeps each planner turn the sums of its calls', async () => {
    expect((await query('SELECT usd, tokens_in, tokens_out FROM backlog_turns'))[0]).toEqual({
      usd: 1,
      tokens_in: 11,
      tokens_out: 5,
    });
  });

  it('links the call of a visit attempt that no visit held, and leaves the ping', async () => {
    const rows = await query<{ step_stat_id: number; kind: string }>(
      `SELECT step_stat_id, kind FROM agent_exchanges WHERE attempt_id = 'attempt-1' ORDER BY id`,
    );
    expect(rows.map((row) => [row.kind, row.step_stat_id])).toEqual([
      ['call', 1],
      ['call', 1],
      ['ping', 0],
    ]);
    expect((await query('SELECT usd, tokens_in, tokens_out FROM step_stats WHERE id = 1'))[0]).toEqual({
      usd: 3,
      tokens_in: 33,
      tokens_out: 6,
    });
  });

  it('writes the money of a visit from every call it holds and its report time from those but the helpers', async () => {
    const stats = await query('SELECT id, report_ms, usd FROM step_stats ORDER BY id');
    expect(stats[1]).toEqual({ id: 2, report_ms: 700, usd: 0.35 });
  });

  it('marks every row counted', async () => {
    for (const table of ['agent_exchanges', 'step_stats', 'loop_events']) {
      expect(await query(`SELECT id FROM ${table} WHERE kept <> 1`)).toEqual([]);
    }
  });

  it('names only run columns as kept fields', () => {
    const metadata = dataSource.getMetadata(RunEntity);
    for (const field of KEPT_RUN_FIELDS) expect(metadata.findColumnWithPropertyName(field)).toBeDefined();
  });

  it('is followed only by the run-files and pass-failure migrations', () => {
    expect(migrations.slice(-4, -2).map((migration) => migration.name)).toEqual([
      VisitAttemptCalls1800300000000.name,
      KeptFigures1800300000001.name,
    ]);
  });

  it('changes nothing when it runs again', async () => {
    const before = await query('SELECT * FROM runs ORDER BY id');
    const runner = dataSource.createQueryRunner();
    try {
      await new VisitAttemptCalls1800300000000().up(runner);
      await new KeptFigures1800300000001().up(runner);
    } finally {
      await runner.release();
    }
    expect(await query('SELECT * FROM runs ORDER BY id')).toEqual(before);
  });
});
