import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { migratedDatabase, type PostgresDatabase } from '../../testing/postgres-database.spec-helpers';
import { installPostgresTypes } from './postgres-types';

describe('installPostgresTypes', () => {
  let database: PostgresDatabase;
  let dataSource: DataSource;

  beforeEach(async () => {
    installPostgresTypes();
    installPostgresTypes();
    database = await migratedDatabase();
    dataSource = await new DataSource(database.options).initialize();
  });

  afterEach(async () => {
    await dataSource.destroy();
    await database.close();
  });

  it('reads a count, a sum and an average as numbers', async () => {
    const rows = await dataSource.query<Record<string, unknown>[]>(
      `SELECT count(*) AS n, sum(v) AS total, avg(v) AS mean FROM (VALUES (1), (2), (4)) AS t(v)`,
    );
    expect(rows[0]).toEqual({ n: 3, total: 7, mean: 7 / 3 });
  });
});
