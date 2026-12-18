import { DataSource } from 'typeorm';
import { emptyDatabase, migratedDatabase, type PostgresDatabase } from './postgres-database.spec-helpers';

async function onDatabase<T>(database: PostgresDatabase, work: (dataSource: DataSource) => Promise<T>): Promise<T> {
  const dataSource = await new DataSource(database.options).initialize();
  try {
    return await work(dataSource);
  } finally {
    await dataSource.destroy();
  }
}

async function databaseExists(name: string): Promise<boolean> {
  const other = await emptyDatabase();
  try {
    const rows = await onDatabase(other, (dataSource) =>
      dataSource.query(`SELECT 1 FROM pg_database WHERE datname = $1`, [name]),
    );
    return (rows as unknown[]).length > 0;
  } finally {
    await other.close();
  }
}

describe('the PostgreSQL test databases', () => {
  it('gives each test its own migrated database and drops it on close', async () => {
    const first = await migratedDatabase();
    const second = await migratedDatabase();
    try {
      expect(first.name).not.toBe(second.name);
      await onDatabase(first, (dataSource) =>
        dataSource.query(`INSERT INTO "server_settings" ("key", "value") VALUES ('a', '1')`),
      );
      const rows = await onDatabase(second, (dataSource) => dataSource.query(`SELECT * FROM "server_settings"`));
      expect(rows).toEqual([]);
    } finally {
      await first.close();
      await second.close();
    }
    expect(await databaseExists(first.name)).toBe(false);
    expect(await databaseExists(second.name)).toBe(false);
  });

  it('gives an empty database with no tables and the C collation', async () => {
    const database = await emptyDatabase();
    try {
      const tables = await onDatabase(database, (dataSource) =>
        dataSource.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`),
      );
      const collation = await onDatabase(database, (dataSource) =>
        dataSource.query(`SELECT datcollate, datctype FROM pg_database WHERE datname = current_database()`),
      );
      expect(tables).toEqual([]);
      expect(collation).toEqual([{ datcollate: 'C', datctype: 'C' }]);
    } finally {
      await database.close();
    }
  });
});
