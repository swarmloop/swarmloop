import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { migratedDatabase, type PostgresDatabase } from '../../testing/postgres-database.spec-helpers';
import { entities } from '../entities';

/**
 * The strict check, an empty log of the schema builder, cannot hold on PostgreSQL: an entity declares `integer`, and the
 * schema holds `bigint` for it, so the builder always asks to retype those columns. What can drift is what is compared here.
 */
describe('history migrations', () => {
  let database: PostgresDatabase;
  let dataSource: DataSource;

  beforeEach(async () => {
    database = await migratedDatabase();
    dataSource = await new DataSource({ ...database.options, entities }).initialize();
  });

  afterEach(async () => {
    await dataSource.destroy();
    await database.close();
  });

  it('have a table and a column for every column of every entity, with its nullability', async () => {
    const found = await dataSource.query<{ table_name: string; column_name: string; is_nullable: string }[]>(
      'SELECT table_name, column_name, is_nullable FROM information_schema.columns WHERE table_schema = current_schema()',
    );
    const migrated = new Map(found.map((column) => [`${column.table_name}.${column.column_name}`, column.is_nullable]));
    const missing: string[] = [];
    const nullability: string[] = [];
    for (const metadata of dataSource.entityMetadatas) {
      for (const column of metadata.columns) {
        const name = `${metadata.tableName}.${column.databaseName}`;
        const nullable = migrated.get(name);
        if (nullable === undefined) missing.push(name);
        else if (!column.isPrimary && (nullable === 'YES') !== column.isNullable) nullability.push(name);
      }
    }
    expect(missing).toEqual([]);
    expect(nullability).toEqual([]);
  });

  it('have every index and unique index the entities declare', async () => {
    const found = await dataSource.query<{ indexname: string }[]>(
      'SELECT indexname FROM pg_indexes WHERE schemaname = current_schema()',
    );
    const migrated = new Set(found.map((index) => index.indexname));
    const missing = dataSource.entityMetadatas.flatMap((metadata) =>
      metadata.indices.filter((index) => index.name && !migrated.has(index.name)).map((index) => index.name),
    );
    expect(missing).toEqual([]);
  });

  it('drop backlog_tasks and the split column of runs, and no entity maps either', async () => {
    const table = await dataSource.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = 'backlog_tasks'`,
    );
    const column = await dataSource.query(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'runs' AND column_name = 'split'`,
    );
    expect(table).toEqual([]);
    expect(column).toEqual([]);
    expect(dataSource.entityMetadatas.map((metadata) => metadata.tableName)).not.toContain('backlog_tasks');
    const runs = dataSource.entityMetadatas.find((metadata) => metadata.tableName === 'runs');
    expect(runs?.columns.map((mapped) => mapped.databaseName)).not.toContain('split');
  });
});
