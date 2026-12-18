import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { migratedDatabase, type PostgresDatabase } from '../../testing/postgres-database.spec-helpers';
import { isUniqueViolation, isWriteConflict } from './driver-errors';

async function caught(work: Promise<unknown>): Promise<unknown> {
  return work.then(
    () => undefined,
    (error: unknown) => error,
  );
}

describe('driver errors', () => {
  let database: PostgresDatabase;
  let dataSource: DataSource;
  beforeEach(async () => {
    database = await migratedDatabase();
    dataSource = await new DataSource(database.options).initialize();
    await dataSource.query('CREATE TABLE item (name text NOT NULL)');
    await dataSource.query('CREATE UNIQUE INDEX item_name ON item (name)');
  });
  afterEach(async () => {
    await dataSource.destroy();
    await database.close();
  });

  it('recognizes the error of a duplicate on a unique index, and only that', async () => {
    await dataSource.query("INSERT INTO item (name) VALUES ('a')");
    const duplicate = await caught(dataSource.query("INSERT INTO item (name) VALUES ('a')"));
    expect(isUniqueViolation(duplicate)).toBe(true);
    expect(isWriteConflict(duplicate)).toBe(false);
    expect(isUniqueViolation(new Error('boom'))).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
  });

  it('recognizes the codes of a write that lost to another writer, and only those', () => {
    for (const code of ['40001', '40P01', '55P03']) {
      expect(isWriteConflict({ driverError: { code } })).toBe(true);
      expect(isWriteConflict({ code })).toBe(true);
      expect(isUniqueViolation({ code })).toBe(false);
    }
    expect(isWriteConflict({ driverError: { code: '23505' } })).toBe(false);
    expect(isWriteConflict(new Error('boom'))).toBe(false);
    expect(isWriteConflict(null)).toBe(false);
  });
});
