import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { RunTaskColumns1798600000000 } from './1798600000000-run-task-columns';
import { insert } from './migration-insert.spec-helpers';

interface Info {
  name: string;
  notnull: number;
  dflt_value: string | null;
}

/** A database as the build before this one left it: the old tables, without the new columns and the new table. */
async function oldDatabase(): Promise<DataSource> {
  const dataSource = await new DataSource({ type: 'better-sqlite3', database: ':memory:' }).initialize();
  await dataSource.query(
    `CREATE TABLE "runs" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "key" text NOT NULL, "prompt" text, "task_id" text)`,
  );
  await dataSource.query(
    `CREATE TABLE "backlog_turns" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "usd" float NOT NULL DEFAULT (0))`,
  );
  return dataSource;
}

async function migrate(dataSource: DataSource): Promise<void> {
  const runner = dataSource.createQueryRunner();
  try {
    await new RunTaskColumns1798600000000().up(runner);
  } finally {
    await runner.release();
  }
}

describe('RunTaskColumns1798600000000', () => {
  let dataSource: DataSource;

  beforeEach(async () => {
    dataSource = await oldDatabase();
  });

  afterEach(async () => {
    await dataSource.destroy();
  });

  it('gives an old run row the task columns with their defaults and keeps its values', async () => {
    await insert(dataSource, 'runs', { key: 'PROJ-1', prompt: 'Fix it', task_id: 'f1' });

    await migrate(dataSource);

    const [row] = await dataSource.query('SELECT * FROM runs');
    expect(row).toMatchObject({
      key: 'PROJ-1',
      prompt: 'Fix it',
      task_id: 'f1',
      backlog_id: null,
      milestone_id: null,
      position: null,
      covers: '[]',
      files: '[]',
      proof: '[]',
      manual: 0,
      fixes_main: null,
      made_by: null,
      merge_ok: 0,
      run_now: 0,
      attachments: '[]',
      attachments_owner: null,
      task_revision: 0,
      task_status: null,
      task_note: '',
      merged: '{}',
    });
  });

  it('adds the milestone to the turns and leaves an old turn without one', async () => {
    await insert(dataSource, 'backlog_turns', { usd: 1.5 });

    await migrate(dataSource);

    expect(await dataSource.query('SELECT usd, milestone_id FROM backlog_turns')).toEqual([
      { usd: 1.5, milestone_id: null },
    ]);
  });

  it('creates the dependency table, keyed on both runs', async () => {
    await migrate(dataSource);

    const columns = await dataSource.query<(Info & { pk: number })[]>(`PRAGMA table_info("run_dependencies")`);
    expect(columns.map((column) => [column.name, column.pk])).toEqual([
      ['run_id', 1],
      ['depends_on_run_id', 2],
    ]);
    await dataSource.query('INSERT INTO run_dependencies VALUES (1, 2)');
    await expect(dataSource.query('INSERT INTO run_dependencies VALUES (1, 2)')).rejects.toThrow();
  });

  it('runs again on a database that already has them', async () => {
    await migrate(dataSource);
    await expect(migrate(dataSource)).resolves.toBeUndefined();
  });
});
