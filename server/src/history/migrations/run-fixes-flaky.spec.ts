import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { RunFixesFlaky1799800000000 } from './1799800000000-run-fixes-flaky';
import { insert } from './migration-insert.spec-helpers';

async function migrate(dataSource: DataSource): Promise<void> {
  const runner = dataSource.createQueryRunner();
  try {
    await new RunFixesFlaky1799800000000().up(runner);
  } finally {
    await runner.release();
  }
}

describe('RunFixesFlaky1799800000000', () => {
  let dataSource: DataSource;

  beforeEach(async () => {
    dataSource = await new DataSource({ type: 'better-sqlite3', database: ':memory:' }).initialize();
    await dataSource.query(
      `CREATE TABLE "runs" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "key" text NOT NULL, "fixes_main" text)`,
    );
  });

  afterEach(async () => {
    await dataSource.destroy();
  });

  it('gives an old run row an empty fixes_flaky and keeps its values', async () => {
    await insert(dataSource, 'runs', { key: 'PROJ-1', fixes_main: 'web' });

    await migrate(dataSource);

    expect(await dataSource.query('SELECT key, fixes_main, fixes_flaky FROM runs')).toEqual([
      { key: 'PROJ-1', fixes_main: 'web', fixes_flaky: null },
    ]);
  });

  it('adds the column once', async () => {
    await migrate(dataSource);
    await expect(migrate(dataSource)).resolves.toBeUndefined();
    const columns = await dataSource.query<{ name: string }[]>(`PRAGMA table_info("runs")`);
    expect(columns.filter((column) => column.name === 'fixes_flaky')).toHaveLength(1);
  });
});
