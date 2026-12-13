import { Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { insert, type Row } from '../migrations/migration-insert.spec-helpers';
import { repositoryDatabase } from '../repository.spec-helpers';
import { KeptFiguresCatchUp } from './catch-up';

const AT = '2026-12-01T10:00:00.000Z';
const TABLES = ['agent_exchanges', 'step_stats', 'loop_events'];

const call = (dataSource: DataSource, values: Row) =>
  insert(dataSource, 'agent_exchanges', { chat_id: 'chat', ...values });

/** Rows as a build before the kept figures wrote them: raw inserts leave kept at its default 0. */
async function seedOlderBuild(dataSource: DataSource): Promise<void> {
  await insert(dataSource, 'backlogs', { id: 1, name: 'main' });
  await insert(dataSource, 'runs', { id: 1, key: 'run-a', spent_usd: 99, tokens: 99, returns: 9 });
  const visit = { run_id: 1, runtime: 'claude', effort: 'high', status: 'done', duration_ms: 1000 };
  await insert(dataSource, 'step_stats', {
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
  await insert(dataSource, 'step_stats', {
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
  const own = { run_key: 'run-a', attempt_id: 'attempt-1' };
  await call(dataSource, { ...own, step_stat_id: 1, own_usd: 1, input_tokens: 10, output_tokens: 5 });
  await call(dataSource, { ...own, step_stat_id: 0, own_usd: 2, input_tokens: 20, cache_read_tokens: 3 });
  await call(dataSource, { ...own, step_stat_id: 0, kind: 'ping', due_at: AT, own_usd: 0.5, input_tokens: 1 });
  const review = { run_key: 'run-a', attempt_id: 'attempt-2', step_stat_id: 2 };
  await call(dataSource, { ...review, own_usd: 0.25, duration_ms: 700, output_tokens: 2 });
  await call(dataSource, { ...review, kind: 'helper', own_usd: 0.1, duration_ms: 300 });
  await insert(dataSource, 'loop_events', { run_id: 1, counter: 'implement', attempt: 1, reason: 'x', created_at: AT });
  await insert(dataSource, 'loop_events', { run_id: 1, counter: 'stall', attempt: 1, reason: 'x', created_at: AT });
  await insert(dataSource, 'backlog_turns', {
    backlog_id: 1,
    turn_key: 'turn-1',
    status: 'applied',
    runtime: 'claude',
    model: 'opus',
    usd: 99,
    created_at: AT,
  });
  await call(dataSource, {
    turn_key: 'turn-1',
    own_usd: 0.4,
    input_tokens: 4,
    cache_write_tokens: 1,
    output_tokens: 2,
  });
  await call(dataSource, { turn_key: 'turn-1', own_usd: 0.6, input_tokens: 6, output_tokens: 3 });
  // Rows whose run is gone.
  await call(dataSource, { run_key: 'run-gone', own_usd: 5 });
  await insert(dataSource, 'step_stats', { ...visit, id: 3, run_id: 77, step: 'implement', attempt_id: 'attempt-3' });
}

describe('kept figures catch-up', () => {
  let db: Awaited<ReturnType<typeof repositoryDatabase>>;
  let dataSource: DataSource;

  beforeEach(async () => {
    db = await repositoryDatabase();
    dataSource = db.app.get(DataSource);
    await seedOlderBuild(dataSource);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await db.close();
  });

  const query = <T = Row>(sql: string): Promise<T[]> => dataSource.query(sql);
  const snapshot = async () =>
    Promise.all([...TABLES, 'runs', 'backlog_turns'].map((t) => query(`SELECT * FROM ${t}`)));

  it('counts the rows of an older build when the module starts', async () => {
    await db.app.init();
    expect((await query('SELECT spent_usd, tokens, active_ms, cpu_peak, mem_peak, returns FROM runs'))[0]).toEqual({
      spent_usd: 3.85,
      tokens: 10 + 5 + 20 + 3 + 1 + 2,
      active_ms: 2000,
      cpu_peak: 70,
      mem_peak: 500,
      returns: 1,
    });
    expect((await query('SELECT usd, tokens_in, tokens_out FROM backlog_turns'))[0]).toEqual({
      usd: 1,
      tokens_in: 11,
      tokens_out: 5,
    });
    const rows = await query<{ kind: string; step_stat_id: number }>(
      `SELECT kind, step_stat_id FROM agent_exchanges WHERE attempt_id = 'attempt-1' ORDER BY id`,
    );
    expect(rows.map((row) => [row.kind, row.step_stat_id])).toEqual([
      ['call', 1],
      ['call', 1],
      ['ping', 0],
    ]);
    expect(await query('SELECT id, usd, tokens_in, tokens_out, report_ms FROM step_stats WHERE id <= 2')).toEqual([
      { id: 1, usd: 3, tokens_in: 33, tokens_out: 5, report_ms: 0 },
      { id: 2, usd: 0.25, tokens_in: 0, tokens_out: 2, report_ms: 700 },
    ]);
    for (const table of TABLES) expect(await query(`SELECT id FROM ${table} WHERE kept <> 1`)).toEqual([]);
  });

  it('changes nothing at a second start', async () => {
    await db.app.init();
    const before = await snapshot();
    await db.app.get(KeptFiguresCatchUp).onModuleInit();
    expect(await snapshot()).toEqual(before);
  });

  it('warns when a batch fails and counts the rows at the next start', async () => {
    await db.app.init();
    await call(dataSource, { run_key: 'run-a', own_usd: 10 });
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(dataSource, 'transaction').mockRejectedValueOnce(new Error('busy'));
    const catchUp = db.app.get(KeptFiguresCatchUp);

    await catchUp.onModuleInit();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('tried again at the next start: busy'));
    expect(await query('SELECT id FROM agent_exchanges WHERE kept = 0')).toHaveLength(1);

    await catchUp.onModuleInit();
    expect(await query('SELECT id FROM agent_exchanges WHERE kept = 0')).toEqual([]);
    expect((await query('SELECT spent_usd FROM runs'))[0]).toEqual({ spent_usd: 13.85 });
  });
});
