import 'reflect-metadata';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { isUniqueViolation, isWriteConflict } from './driver-errors';

async function caught(work: Promise<unknown>): Promise<unknown> {
  return work.then(
    () => undefined,
    (error: unknown) => error,
  );
}

describe('driver errors', () => {
  let directory: string;
  let dataSource: DataSource;
  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), 'driver-errors-'));
    dataSource = new DataSource({ type: 'better-sqlite3', database: join(directory, 'a.sqlite'), timeout: 0 });
    await dataSource.initialize();
    await dataSource.query('CREATE TABLE item (name TEXT NOT NULL)');
    await dataSource.query('CREATE UNIQUE INDEX item_name ON item (name)');
  });
  afterEach(async () => {
    await dataSource.destroy();
    rmSync(directory, { recursive: true, force: true });
  });

  it('recognizes the error of a duplicate on a unique index, and only that', async () => {
    await dataSource.query("INSERT INTO item (name) VALUES ('a')");
    const duplicate = await caught(dataSource.query("INSERT INTO item (name) VALUES ('a')"));
    expect(isUniqueViolation(duplicate)).toBe(true);
    expect(isWriteConflict(duplicate)).toBe(false);
    expect(isUniqueViolation(new Error('boom'))).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
  });

  it('recognizes the error of a write refused while another connection holds the write lock, and only that', async () => {
    const other = new Database(join(directory, 'a.sqlite'));
    other.exec('BEGIN IMMEDIATE');
    try {
      const refused = await caught(dataSource.query("INSERT INTO item (name) VALUES ('b')"));
      expect(isWriteConflict(refused)).toBe(true);
      expect(isUniqueViolation(refused)).toBe(false);
    } finally {
      other.close();
    }
    expect(isWriteConflict(new Error('boom'))).toBe(false);
  });
});
