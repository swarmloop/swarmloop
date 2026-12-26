import { randomBytes } from 'crypto';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import {
  dropRunDatabases,
  emptyDatabase,
  migratedDatabase,
  type PostgresDatabase,
} from './postgres-database.spec-helpers';
import { postgresSettings } from './postgres-server.spec-helpers';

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

  it('drops every database of a run that no test closed', async () => {
    const settings = postgresSettings();
    const run = `drop${randomBytes(4).toString('hex')}`;
    const otherRun = `keep${randomBytes(4).toString('hex')}`;
    const dropped = [1, 2, 3].map((worker) => `swarmloop_${run}_w${worker}_${randomBytes(4).toString('hex')}`);
    const kept = `swarmloop_${otherRun}_w1_${randomBytes(4).toString('hex')}`;
    const client = new Client({
      host: settings.host,
      port: settings.port,
      user: settings.user,
      password: settings.password,
      database: 'postgres',
    });
    await client.connect();
    try {
      for (const name of [...dropped, kept]) await client.query(`CREATE DATABASE "${name}" TEMPLATE template0`);
      await dropRunDatabases(settings, run);
      const { rows } = await client.query<{ datname: string }>(
        `SELECT datname FROM pg_database WHERE datname = ANY($1)`,
        [[...dropped, kept]],
      );
      expect(rows.map((row) => row.datname)).toEqual([kept]);
    } finally {
      await client.query(`DROP DATABASE IF EXISTS "${kept}" WITH (FORCE)`);
      await client.end();
    }
  });
});
