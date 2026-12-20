import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { migratedDatabase } from '../../../testing/postgres-database.spec-helpers';
import { DropHttpCalls1800900000000 } from './1800900000000-drop-http-calls';

async function httpCallsObjects(data: DataSource): Promise<{ tables: string[]; indexes: string[] }> {
  const tables: Array<{ name: string }> = await data.query(
    `SELECT tablename AS name FROM pg_tables WHERE schemaname = current_schema() AND tablename = 'http_calls'`,
  );
  const indexes: Array<{ name: string }> = await data.query(
    `SELECT indexname AS name FROM pg_indexes WHERE schemaname = current_schema() AND tablename = 'http_calls'`,
  );
  return { tables: tables.map((row) => row.name), indexes: indexes.map((row) => row.name) };
}

describe('DropHttpCalls1800900000000', () => {
  it('drops the table and its index from a database that has them, and is safe to run again', async () => {
    const own = await migratedDatabase();
    const data = await new DataSource({ ...own.options }).initialize();
    try {
      const migration = new DropHttpCalls1800900000000();
      const runner = data.createQueryRunner();
      // The database as it was before the migration: the table and its index exist.
      await migration.down(runner);
      expect(await httpCallsObjects(data)).toEqual({
        tables: ['http_calls'],
        indexes: ['http_calls_pkey', 'IDX_http_calls_run_id'],
      });
      await migration.up(runner);
      expect(await httpCallsObjects(data)).toEqual({ tables: [], indexes: [] });
      await migration.up(runner);
      expect(await httpCallsObjects(data)).toEqual({ tables: [], indexes: [] });
      await runner.release();
    } finally {
      await data.destroy();
      await own.close();
    }
  });
});
