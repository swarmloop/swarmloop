import 'reflect-metadata';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { entities } from '../../entities';
import { migratedDatabase, type PostgresDatabase } from '../../../testing/postgres-database.spec-helpers';
import { sqliteMigrationOptions } from '../sqlite-options';

interface Column {
  type: string;
  nullable: boolean;
  default: string | null;
  identity: boolean;
}

interface Schema {
  columns: Map<string, Column>;
  primaryKeys: string[];
  indexes: string[];
  foreignKeys: string[];
}

type Row = Record<string, string | number | boolean | null>;

const SQLITE_TYPES: Record<string, string> = {
  integer: 'bigint',
  float: 'double precision',
  real: 'double precision',
  text: 'text',
  varchar: 'character varying',
  boolean: 'bigint',
};

/** Drops quotes, parentheses and casts, so one predicate reads the same on both engines. */
function plainPredicate(predicate: string): string {
  return predicate
    .replace(/::[a-z ]+/g, '')
    .replace(/["()]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

async function entityBooleans(database: PostgresDatabase): Promise<Set<string>> {
  const dataSource = await new DataSource({ ...database.options, entities }).initialize();
  const booleans = dataSource.entityMetadatas.flatMap((metadata) =>
    metadata.columns
      .filter((column) => column.type === 'boolean')
      .map((column) => `${metadata.tableName}.${column.databaseName}`),
  );
  await dataSource.destroy();
  return new Set(booleans);
}

function sqliteColumn(table: string, row: Row, booleans: Set<string>, primaryCount: number): Column {
  const name = `${table}.${String(row.name)}`;
  const isBoolean = booleans.has(name);
  const primary = Number(row.pk) > 0;
  const identity = primary && primaryCount === 1 && String(row.type).toLowerCase() === 'integer';
  const given = row.dflt_value === null ? null : String(row.dflt_value);
  const fallback = isBoolean && given !== null ? (given === '0' ? 'false' : 'true') : given;
  return {
    type: isBoolean ? 'boolean' : SQLITE_TYPES[String(row.type).toLowerCase()],
    nullable: !primary && Number(row.notnull) === 0,
    default: fallback,
    identity,
  };
}

async function sqliteIndexes(dataSource: DataSource, table: string): Promise<string[]> {
  const list = await dataSource.query<Row[]>(`PRAGMA index_list("${table}")`);
  const found: string[] = [];
  for (const index of list.filter((entry) => entry.origin !== 'pk')) {
    const info = await dataSource.query<Row[]>(`PRAGMA index_info("${String(index.name)}")`);
    const columns = info.map((column) => String(column.name)).join(',');
    const created = index.origin === 'c';
    const master = await dataSource.query<Row[]>(`SELECT sql FROM sqlite_master WHERE name = ?`, [index.name]);
    const where = /\sWHERE\s(.*)$/s.exec(String(master[0]?.sql ?? ''))?.[1];
    const named = created ? String(index.name) : 'unique constraint';
    found.push(
      `${named} ${table}(${columns}) unique=${Number(index.unique) === 1} where=${plainPredicate(where ?? '')}`,
    );
  }
  return found;
}

async function readSqlite(file: string, booleans: Set<string>): Promise<Schema> {
  const dataSource = await new DataSource(sqliteMigrationOptions(file)).initialize();
  const schema: Schema = { columns: new Map(), primaryKeys: [], indexes: [], foreignKeys: [] };
  const tables = await dataSource.query<{ name: string }[]>(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'migrations'`,
  );
  for (const { name: table } of tables) {
    const rows = await dataSource.query<Row[]>(`PRAGMA table_info("${table}")`);
    const primaryCount = rows.filter((row) => Number(row.pk) > 0).length;
    for (const row of rows) {
      schema.columns.set(`${table}.${String(row.name)}`, sqliteColumn(table, row, booleans, primaryCount));
    }
    const keys = rows.filter((row) => Number(row.pk) > 0).sort((a, b) => Number(a.pk) - Number(b.pk));
    schema.primaryKeys.push(`${table}(${keys.map((row) => String(row.name)).join(',')})`);
    schema.indexes.push(...(await sqliteIndexes(dataSource, table)));
    const foreign = await dataSource.query<Row[]>(`PRAGMA foreign_key_list("${table}")`);
    schema.foreignKeys.push(
      ...foreign.map(
        (key) => `${table}.${String(key.from)} -> ${String(key.table)}.${String(key.to)} ${String(key.on_delete)}`,
      ),
    );
  }
  await dataSource.destroy();
  return schema;
}

const COLUMNS_SQL = `SELECT table_name, column_name, data_type, is_nullable, column_default, is_identity
  FROM information_schema.columns WHERE table_schema = 'public' AND table_name <> 'migrations'`;

const KEYS_SQL = `SELECT t.relname AS table_name, i.relname AS index_name, ix.indisunique AS is_unique, ix.indisprimary AS is_primary,
    (SELECT string_agg(a.attname, ',' ORDER BY k.ord) FROM unnest(ix.indkey) WITH ORDINALITY k(attnum, ord)
      JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum) AS columns,
    pg_get_expr(ix.indpred, ix.indrelid) AS predicate,
    EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conindid = i.oid AND c.contype = 'u') AS is_constraint
  FROM pg_index ix JOIN pg_class i ON i.oid = ix.indexrelid JOIN pg_class t ON t.oid = ix.indrelid
  JOIN pg_namespace n ON n.oid = t.relnamespace WHERE n.nspname = 'public' AND t.relname <> 'migrations'`;

const FOREIGN_KEYS_SQL = `SELECT c.conrelid::regclass::text AS table_name, a.attname AS from_column, c.confrelid::regclass::text AS to_table,
    f.attname AS to_column, c.confdeltype AS on_delete, c.convalidated AS validated
  FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
  JOIN pg_attribute f ON f.attrelid = c.confrelid AND f.attnum = c.confkey[1]
  WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace`;

const ON_DELETE: Record<string, string> = {
  a: 'NO ACTION',
  c: 'CASCADE',
  n: 'SET NULL',
  r: 'RESTRICT',
  d: 'SET DEFAULT',
};

function postgresColumn(row: Row): Column {
  const given = row.column_default === null ? null : plainPredicate(String(row.column_default));
  return {
    type: String(row.data_type),
    nullable: row.is_nullable === 'YES',
    default: row.is_identity === 'YES' ? null : given,
    identity: row.is_identity === 'YES',
  };
}

function postgresIndex(row: Row): string {
  const named = row.is_constraint ? 'unique constraint' : String(row.index_name);
  const where = plainPredicate(String(row.predicate ?? ''));
  return `${named} ${String(row.table_name)}(${String(row.columns)}) unique=${String(row.is_unique)} where=${where}`;
}

async function readPostgres(dataSource: DataSource): Promise<Schema> {
  const columns = await dataSource.query<Row[]>(COLUMNS_SQL);
  const keys = await dataSource.query<Row[]>(KEYS_SQL);
  const foreign = await dataSource.query<Row[]>(FOREIGN_KEYS_SQL);
  return {
    columns: new Map(
      columns.map((row) => [`${String(row.table_name)}.${String(row.column_name)}`, postgresColumn(row)]),
    ),
    primaryKeys: keys.filter((row) => row.is_primary).map((row) => `${String(row.table_name)}(${String(row.columns)})`),
    indexes: keys.filter((row) => !row.is_primary).map(postgresIndex),
    foreignKeys: foreign.map(
      (row) =>
        `${String(row.table_name)}.${String(row.from_column)} -> ${String(row.to_table)}.${String(row.to_column)} ` +
        `${ON_DELETE[String(row.on_delete)]} ${row.validated ? 'validated' : 'not valid'}`,
    ),
  };
}

describe('the PostgreSQL initial schema', () => {
  let directory: string;
  let database: PostgresDatabase;
  let dataSource: DataSource;
  let sqlite: Schema;
  let postgres: Schema;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'swarmloop-schema-'));
    database = await migratedDatabase();
    sqlite = await readSqlite(join(directory, 'schema.sqlite'), await entityBooleans(database));
    dataSource = await new DataSource(database.options).initialize();
    postgres = await readPostgres(dataSource);
  });

  afterAll(async () => {
    await dataSource.destroy();
    await database.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it('has the tables and columns of the last SQLite schema, and commands.seq and the columns later migrations add besides', () => {
    const extra = [...postgres.columns.keys()].filter((name) => !sqlite.columns.has(name));
    const missing = [...sqlite.columns.keys()].filter((name) => !postgres.columns.has(name));
    expect(extra).toEqual(['commands.seq', 'runs.eta']);
    expect(missing).toEqual([]);
  });

  it('maps each column to the same nullability, default and mapped type', () => {
    for (const [name, column] of sqlite.columns) {
      expect({ name, ...postgres.columns.get(name) }).toEqual({ name, ...column });
    }
  });

  it('gives commands.seq an identity', () => {
    expect(postgres.columns.get('commands.seq')).toEqual({
      type: 'bigint',
      nullable: false,
      default: null,
      identity: true,
    });
  });

  it('has the same primary keys and indexes', () => {
    expect([...postgres.primaryKeys].sort()).toEqual([...sqlite.primaryKeys].sort());
    expect([...postgres.indexes].sort()).toEqual([...sqlite.indexes].sort());
  });

  it('has the foreign keys of the SQLite schema as NOT VALID, with their ON DELETE', () => {
    const expected = sqlite.foreignKeys.map((key) => `${key} not valid`);
    expect([...postgres.foreignKeys].sort()).toEqual([...expected].sort());
  });
});
