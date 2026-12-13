import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { ChainedDependencies1800100000000 } from './1800100000000-chained-dependencies';
import { insert } from './migration-insert.spec-helpers';

describe('ChainedDependencies1800100000000', () => {
  let dataSource: DataSource;

  beforeEach(async () => {
    dataSource = await new DataSource({ type: 'better-sqlite3', database: ':memory:' }).initialize();
    await dataSource.query(
      `CREATE TABLE "runs" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "backlog_id" integer, "task_id" text)`,
    );
    await dataSource.query(
      `CREATE TABLE "backlog_decisions" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "backlog_id" integer NOT NULL, "text" text NOT NULL)`,
    );
    await dataSource.query(
      `CREATE TABLE "run_dependencies" ("run_id" integer NOT NULL, "depends_on_run_id" integer NOT NULL, PRIMARY KEY ("run_id", "depends_on_run_id"))`,
    );
  });

  afterEach(async () => {
    await dataSource.destroy();
  });

  async function migrate(): Promise<void> {
    const runner = dataSource.createQueryRunner();
    try {
      await new ChainedDependencies1800100000000().up(runner);
    } finally {
      await runner.release();
    }
  }

  const read = () =>
    dataSource.query(
      'SELECT run_id, depends_on_run_id, chained FROM run_dependencies ORDER BY run_id, depends_on_run_id',
    );

  async function seed(): Promise<void> {
    // Backlog 1: tasks a (1), b (2), c (3), and a_x (4). Backlog 2: tasks a (5), b (6) with the same slugs.
    for (const [backlogId, taskId] of [
      [1, 'a'],
      [1, 'b'],
      [1, 'c'],
      [1, 'a_x'],
      [2, 'a'],
      [2, 'b'],
    ] as const) {
      await insert(dataSource, 'runs', { backlog_id: backlogId, task_id: taskId });
    }
    await insert(dataSource, 'backlog_decisions', { backlog_id: 1, text: 'b depends on a: both change x.ts' });
    for (const [runId, dependsOn] of [
      [2, 1],
      [3, 1],
      [6, 5],
      [4, 1],
    ]) {
      await insert(dataSource, 'run_dependencies', { run_id: runId, depends_on_run_id: dependsOn });
    }
  }

  it('marks the row a decisions line names and leaves a written row, another backlog and a wildcard slug alone', async () => {
    await seed();

    await migrate();

    expect(await read()).toEqual([
      { run_id: 2, depends_on_run_id: 1, chained: 1 },
      { run_id: 3, depends_on_run_id: 1, chained: 0 },
      { run_id: 4, depends_on_run_id: 1, chained: 0 },
      { run_id: 6, depends_on_run_id: 5, chained: 0 },
    ]);
  });

  it('changes nothing on a second run', async () => {
    await seed();

    await migrate();
    await migrate();

    expect((await read()).map((row: { chained: number }) => row.chained)).toEqual([1, 0, 0, 0]);
  });
});
