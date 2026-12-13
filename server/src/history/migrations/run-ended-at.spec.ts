import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { RunEndedAt1800000000000 } from './1800000000000-run-ended-at';
import { insert } from './migration-insert.spec-helpers';

async function migrate(dataSource: DataSource): Promise<void> {
  const runner = dataSource.createQueryRunner();
  try {
    await new RunEndedAt1800000000000().up(runner);
  } finally {
    await runner.release();
  }
}

describe('RunEndedAt1800000000000', () => {
  let dataSource: DataSource;

  beforeEach(async () => {
    dataSource = await new DataSource({ type: 'better-sqlite3', database: ':memory:' }).initialize();
    await dataSource.query(
      `CREATE TABLE "runs" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "key" text NOT NULL, "status" text NOT NULL, "done_at" text, "updated_at" text NOT NULL)`,
    );
  });

  afterEach(async () => {
    await dataSource.destroy();
  });

  it('backfills a done and a failed run from the done time, else the last update, and leaves others null', async () => {
    await insert(dataSource, 'runs', { key: 'A-1', status: 'done', done_at: '2026-01-02', updated_at: '2026-01-03' });
    await insert(dataSource, 'runs', { key: 'A-2', status: 'failed', done_at: null, updated_at: '2026-01-04' });
    await insert(dataSource, 'runs', { key: 'A-3', status: 'running', done_at: null, updated_at: '2026-01-05' });

    await migrate(dataSource);

    expect(await dataSource.query('SELECT key, ended_at FROM runs ORDER BY key')).toEqual([
      { key: 'A-1', ended_at: '2026-01-02' },
      { key: 'A-2', ended_at: '2026-01-04' },
      { key: 'A-3', ended_at: null },
    ]);
  });

  it('adds the column once and keeps an ended time that is already stored', async () => {
    await insert(dataSource, 'runs', { key: 'A-1', status: 'done', done_at: '2026-01-02', updated_at: '2026-01-03' });
    await migrate(dataSource);
    await dataSource.query(`UPDATE runs SET ended_at = 'kept'`);
    await expect(migrate(dataSource)).resolves.toBeUndefined();
    const columns = await dataSource.query<{ name: string }[]>(`PRAGMA table_info("runs")`);
    expect(columns.filter((column) => column.name === 'ended_at')).toHaveLength(1);
    expect(await dataSource.query('SELECT ended_at FROM runs')).toEqual([{ ended_at: 'kept' }]);
  });
});
