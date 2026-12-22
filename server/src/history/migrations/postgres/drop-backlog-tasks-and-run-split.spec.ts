import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { migratedDatabase } from '../../../testing/postgres-database.spec-helpers';
import { DropBacklogTasksAndRunSplit1801100000000 } from './1801100000000-drop-backlog-tasks-and-run-split';

async function dropped(data: DataSource): Promise<{ tables: string[]; indexes: string[]; columns: string[] }> {
  const tables: Array<{ name: string }> = await data.query(
    `SELECT tablename AS name FROM pg_tables WHERE schemaname = current_schema() AND tablename = 'backlog_tasks'`,
  );
  const indexes: Array<{ name: string }> = await data.query(
    `SELECT indexname AS name FROM pg_indexes WHERE schemaname = current_schema() AND tablename = 'backlog_tasks'`,
  );
  const columns: Array<{ name: string }> = await data.query(
    `SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'runs' AND column_name = 'split'`,
  );
  return {
    tables: tables.map((row) => row.name),
    indexes: indexes.map((row) => row.name).sort(),
    columns: columns.map((row) => row.name),
  };
}

describe('DropBacklogTasksAndRunSplit1801100000000', () => {
  it('drops the table, its indexes and the split column of runs, and is safe to run again', async () => {
    const own = await migratedDatabase();
    const data = await new DataSource({ ...own.options }).initialize();
    try {
      const migration = new DropBacklogTasksAndRunSplit1801100000000();
      const runner = data.createQueryRunner();
      // The database as it was before the migration: the table, its indexes and the column exist.
      await migration.down(runner);
      expect(await dropped(data)).toEqual({
        tables: ['backlog_tasks'],
        indexes: ['backlog_tasks_pkey', 'IDX_backlog_tasks_backlog_slug', 'IDX_backlog_tasks_run_key'].sort(),
        columns: ['split'],
      });
      await migration.up(runner);
      expect(await dropped(data)).toEqual({ tables: [], indexes: [], columns: [] });
      await migration.up(runner);
      expect(await dropped(data)).toEqual({ tables: [], indexes: [], columns: [] });
      await runner.release();
    } finally {
      await data.destroy();
      await own.close();
    }
  });
});
