import 'reflect-metadata';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Client } from 'pg';
import { DataSource, type MigrationInterface } from 'typeorm';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { oldInstall, type InstallRow, type InstallValue } from '../../testing/sqlite-install.spec-helpers';
import { emptyDatabase, type PostgresDatabase } from '../../testing/postgres-database.spec-helpers';
import { InitialSchema1800600000000 } from '../migrations/postgres/1800600000000-initial-schema';
import { ForeignKeys1800600000002 } from '../migrations/postgres/1800600000002-foreign-keys';
import { postgresMigrations } from '../migrations/postgres';
import { sqliteMigrationOptions } from '../migrations/sqlite-options';
import { sqliteMove, type MoveSeam } from './move-migration';

type Normalized = string | number | null;

let db: PostgresDatabase;
let root: string;

beforeEach(async () => {
  db = await emptyDatabase();
  root = mkdtempSync(join(tmpdir(), 'sqlite-move-'));
});

afterEach(async () => {
  await db.close();
  rmSync(root, { recursive: true, force: true });
});

async function query<T extends object>(sql: string, params: unknown[] = []): Promise<T[]> {
  const options = db.options;
  const client = new Client({
    host: options.host,
    port: options.port,
    user: options.username,
    password: typeof options.password === 'string' ? options.password : undefined,
    database: options.database,
  });
  await client.connect();
  try {
    return (await client.query(sql, params)).rows as T[];
  } finally {
    await client.end();
  }
}

async function migrate(list: (new () => MigrationInterface)[]): Promise<void> {
  const dataSource = new DataSource({ ...db.options, migrations: list });
  await dataSource.initialize();
  try {
    await dataSource.runMigrations({ transaction: 'each' });
  } finally {
    await dataSource.destroy();
  }
}

function listWith(seam: MoveSeam): (new () => MigrationInterface)[] {
  return [InitialSchema1800600000000, sqliteMove(root, seam), ForeignKeys1800600000002];
}

async function rejection(seam: MoveSeam): Promise<unknown> {
  return migrate(listWith(seam)).then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
}

async function failureOf(seam: MoveSeam): Promise<SwarmloopError> {
  const error = await rejection(seam);
  expect(error).toBeInstanceOf(SwarmloopError);
  return error as SwarmloopError;
}

async function count(table: string): Promise<number> {
  const rows = await query<{ n: string }>(`SELECT count(*) AS n FROM "${table}"`);
  return Number(rows[0].n);
}

async function tableNames(): Promise<string[]> {
  const rows = await query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name <> 'migrations'`,
  );
  return rows.map((row) => row.table_name);
}

async function moveRecords(): Promise<number> {
  const rows = await query<{ name: string }>(`SELECT name FROM migrations WHERE name = 'SqliteMove1800600000001'`);
  return rows.length;
}

async function expectEmpty(): Promise<void> {
  for (const table of await tableNames()) {
    expect(await count(table)).toBe(0);
  }
  expect(await moveRecords()).toBe(0);
}

/** A value the way the install inserted it, written so a PostgreSQL value compares equal to it. */
function expectedValue(value: InstallValue): Normalized {
  if (value === null) {
    return null;
  }
  if (Buffer.isBuffer(value)) {
    return value.toString('hex');
  }
  return typeof value === 'string' ? value.replaceAll('\u0000', '�') : value;
}

function storedValue(value: unknown): Normalized {
  if (value === null) {
    return null;
  }
  if (typeof value === 'boolean') {
    return Number(value);
  }
  if (Buffer.isBuffer(value)) {
    return value.toString('hex');
  }
  if (typeof value === 'string' && /^-?\d+$/.test(value)) {
    return Number(value);
  }
  return value as string | number;
}

function sortedRows(rows: Record<string, Normalized>[]): string[] {
  return rows.map((row) => JSON.stringify(Object.entries(row).sort(([a], [b]) => a.localeCompare(b)))).sort();
}

/** The tables the move copies and the PostgreSQL migrations 1800900000000 and 1801100000000 then drop, so none is left to read. */
const DROPPED_AFTER_MOVE = ['http_calls', 'backlog_tasks'];
/** The columns the move copies and the migration 1801100000000 then drops. */
const DROPPED_COLUMNS_AFTER_MOVE: Record<string, string[]> = { runs: ['split'] };

function keptRows(install: { rows: Record<string, InstallRow[]> }): [string, InstallRow[]][] {
  return Object.entries(install.rows).filter(([table]) => !DROPPED_AFTER_MOVE.includes(table));
}

describe('the move of an install into PostgreSQL', () => {
  it('copies every table with the same row counts and values', async () => {
    const install = await oldInstall(root);

    await migrate(postgresMigrations(root));

    expect(Object.keys(install.rows)).toEqual(expect.arrayContaining(['agent_steps', 'step_event_outputs', 'runs']));
    expect(Object.keys(install.rows.runs[0])).toContain('files_removed_at');
    for (const [table, expectedRows] of keptRows(install)) {
      expect(expectedRows.length).toBeGreaterThan(0);
      const stored = await query<Record<string, unknown>>(`SELECT * FROM "${table}"`);
      const shared = Object.keys(expectedRows[0]).filter(
        (column) => !DROPPED_COLUMNS_AFTER_MOVE[table]?.includes(column),
      );
      const read = (row: InstallRow): Record<string, Normalized> =>
        Object.fromEntries(shared.map((column) => [column, expectedValue(row[column])]));
      const actual = stored.map((row) => Object.fromEntries(shared.map((name) => [name, storedValue(row[name])])));
      expect(sortedRows(actual)).toEqual(sortedRows(expectedRows.map(read)));
    }
    expect(await moveRecords()).toBe(1);
  });

  it('continues identity sequences after the largest copied id and keeps the order of commands', async () => {
    const install = await oldInstall(root);

    await migrate(postgresMigrations(root));

    const identities = await query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = current_schema() AND is_identity = 'YES'`,
    );
    expect(identities.length).toBeGreaterThan(0);
    for (const { table_name: table, column_name: column } of identities) {
      const largest = await query<{ n: string }>(`SELECT max("${column}") AS n FROM "${table}"`);
      const next = await query<{ n: string }>(`SELECT nextval(pg_get_serial_sequence($1, $2)) AS n`, [
        `"${table}"`,
        column,
      ]);
      expect(Number(next[0].n)).toBe(Number(largest[0].n) + 1);
    }
    const commands = await query<{ id: string }>(`SELECT id FROM commands ORDER BY seq`);
    expect(commands.map((row) => row.id)).toEqual(install.rows.commands.map((row) => row.id));
  });

  it('migrates a file at an earlier SQLite migration in the copy and moves it', async () => {
    const install = await oldInstall(root, { upTo: 'CredentialCooldowns1796000000001' });

    await migrate(postgresMigrations(root));

    expect(Object.keys(install.rows.runs[0])).toContain('attempts_qa');
    expect(await count('runs')).toBe(install.rows.runs.length);
    expect(await moveRecords()).toBe(1);
  });

  it('leaves the original file as it was and removes the work copy', async () => {
    const install = await oldInstall(root);
    const bytes = readFileSync(install.file);
    const modified = statSync(install.file).mtimeMs;

    await migrate(postgresMigrations(root));

    expect(readFileSync(install.file).equals(bytes)).toBe(true);
    expect(statSync(install.file).mtimeMs).toBe(modified);
    expect(existsSync(join(root, 'data', 'sqlite-move'))).toBe(false);
  });

  it('records the migration and copies nothing when there is no SQLite file', async () => {
    await migrate(postgresMigrations(root));

    expect(await moveRecords()).toBe(1);
    expect(await count('runs')).toBe(0);
  });

  it('replaces U+0000 in text with U+FFFD', async () => {
    const install = await oldInstall(root);
    const [table, column] = Object.entries(install.rows).flatMap(([name, rows]) =>
      Object.entries(rows[0])
        .filter(([, value]) => typeof value === 'string' && value.includes('\u0000'))
        .map(([key]) => [name, key]),
    )[0];

    await migrate(postgresMigrations(root));

    const stored = await query<{ value: string }>(
      `SELECT "${column}" AS value FROM "${table}" WHERE "${column}" LIKE '%before%'`,
    );
    expect(stored.map((row) => row.value)).toEqual(['before�after']);
  });

  it('starts over cleanly after a move that failed part way and moves everything once', async () => {
    const install = await oldInstall(root);
    let tablesStarted = 0;

    const error = await rejection({
      reader: (source) => ({
        ...source,
        columns: (table) => {
          tablesStarted += 1;
          if (tablesStarted === 3) {
            throw new Error('the source stopped');
          }
          return source.columns(table);
        },
      }),
    });
    expect(error).toBeInstanceOf(Error);
    await expectEmpty();
    expect(existsSync(join(root, 'data', 'sqlite-move'))).toBe(false);

    await migrate(postgresMigrations(root));

    for (const [table, rows] of keptRows(install)) {
      expect(await count(table)).toBe(rows.length);
    }
    expect(await moveRecords()).toBe(1);
  });

  it('stops with the space needed when the copy does not fit', async () => {
    await oldInstall(root);

    const error = await failureOf({ free: () => Promise.resolve(1) });

    expect(error.category).toBe('environment');
    expect(error.message).toMatch(/needs \d+ bytes of free space/);
    await expectEmpty();
  });

  it('names the table and column when SQLite has a column PostgreSQL lacks', async () => {
    const install = await oldInstall(root);
    const source = await new DataSource(sqliteMigrationOptions(install.file)).initialize();
    await source.query(`ALTER TABLE "runs" ADD COLUMN "extra_note" text`);
    await source.destroy();

    const error = await failureOf({});

    expect(error.category).toBe('environment');
    expect(error.message).toContain('runs');
    expect(error.message).toContain('extra_note');
    expect(error.message).toContain('next start tries again');
    await expectEmpty();
  });

  it('names the table when the counts differ after the copy', async () => {
    await oldInstall(root);

    const error = await failureOf({
      reader: (source) => ({
        ...source,
        rowsAfter: async (table, columns, last, limit) =>
          (await source.rowsAfter(table, columns, last, limit)).filter((row) => table !== 'runs' || row.rowid !== 3),
      }),
    });

    expect(error.category).toBe('environment');
    expect(error.message).toContain('runs has 3 rows in SQLite and 2 in PostgreSQL');
    await expectEmpty();
  });
});
