import type { Logger } from '@nestjs/common';
import type { DataSource, QueryRunner } from 'typeorm';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { postgresText } from '../database/postgres-text';

/** One row of a SQLite table: its rowid and its values in the order of the columns that were asked for. */
export interface SourceRow {
  rowid: number;
  values: unknown[];
}

/** Where the rows to move come from: the migrated copy of an install's SQLite file. */
export interface TableReader {
  tables(): Promise<string[]>;
  columns(table: string): Promise<string[]>;
  count(table: string): Promise<number>;
  /** At most `limit` rows with a rowid above `lastRowid`, in rowid order. */
  rowsAfter(table: string, columns: string[], lastRowid: number, limit: number): Promise<SourceRow[]>;
}

interface TargetColumn {
  type: string;
  identity: boolean;
}

interface ColumnRow {
  table_name: string;
  column_name: string;
  data_type: string;
  is_identity: string;
}

/** PostgreSQL takes at most 65535 parameters in one statement. */
const PARAMETER_LIMIT = 65535;
/** A table of large texts must not fill memory, so a batch holds at most this many rows. */
const ROW_CAP = 1000;
const RETRY_NOTE = 'The next start tries again.';

/** The reader over a data source opened on the SQLite copy. */
export function sqliteReader(source: DataSource): TableReader {
  return {
    async tables() {
      const rows: { name: string }[] = await source.query(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('migrations', 'sqlite_sequence') AND name NOT LIKE 'sqlite_%' ORDER BY name`,
      );
      return rows.map((row) => row.name);
    },
    async columns(table) {
      const rows: { name: string }[] = await source.query(`PRAGMA table_info("${table}")`);
      return rows.map((row) => row.name);
    },
    async count(table) {
      const rows: { n: number }[] = await source.query(`SELECT count(*) AS n FROM "${table}"`);
      return rows[0].n;
    },
    async rowsAfter(table, columns, lastRowid, limit) {
      const list = columns.map((column) => `"${column}"`).join(', ');
      const rows: Record<string, unknown>[] = await source.query(
        `SELECT rowid AS "swarmloop_rowid", ${list} FROM "${table}" WHERE rowid > ? ORDER BY rowid LIMIT ?`,
        [lastRowid, limit],
      );
      return rows.map((row) => ({ rowid: Number(row.swarmloop_rowid), values: columns.map((column) => row[column]) }));
    },
  };
}

async function targetColumns(queryRunner: QueryRunner): Promise<Map<string, Map<string, TargetColumn>>> {
  const rows = (await queryRunner.query(
    `SELECT table_name, column_name, data_type, is_identity FROM information_schema.columns WHERE table_schema = current_schema()`,
  )) as ColumnRow[];
  const tables = new Map<string, Map<string, TargetColumn>>();
  for (const row of rows) {
    const columns = tables.get(row.table_name) ?? new Map<string, TargetColumn>();
    columns.set(row.column_name, { type: row.data_type, identity: row.is_identity === 'YES' });
    tables.set(row.table_name, columns);
  }
  return tables;
}

function failure(message: string): SwarmloopError {
  return new SwarmloopError(`${message} ${RETRY_NOTE}`, { category: 'environment' });
}

/** A SQLite value as PostgreSQL's column takes it; `replaced` counts the U+0000 characters that text loses. */
function convert(value: unknown, column: TargetColumn, replaced: { count: number }): unknown {
  if (column.type === 'boolean' && typeof value === 'number') {
    return value !== 0;
  }
  if (typeof value === 'string') {
    replaced.count += value.split('\u0000').length - 1;
    return postgresText(value);
  }
  return value;
}

async function insertRows(
  queryRunner: QueryRunner,
  table: string,
  columns: string[],
  parameters: unknown[],
): Promise<void> {
  const tuples: string[] = [];
  for (let first = 0; first < parameters.length; first += columns.length) {
    tuples.push(`(${columns.map((_, offset) => `$${first + offset + 1}`).join(', ')})`);
  }
  await queryRunner.query(
    `INSERT INTO "${table}" (${columns.map((column) => `"${column}"`).join(', ')}) VALUES ${tuples.join(', ')}`,
    parameters,
  );
}

async function copyTable(
  reader: TableReader,
  queryRunner: QueryRunner,
  table: string,
  target: Map<string, TargetColumn>,
  logger: Logger,
): Promise<string[]> {
  const columns = await reader.columns(table);
  for (const column of columns) {
    if (!target.has(column)) {
      throw failure(`The SQLite table ${table} has a column ${column} that PostgreSQL lacks.`);
    }
  }
  const expected = await reader.count(table);
  const size = Math.min(ROW_CAP, Math.floor(PARAMETER_LIMIT / columns.length));
  const replaced = { count: 0 };
  let last = Number.MIN_SAFE_INTEGER;
  for (;;) {
    const rows = await reader.rowsAfter(table, columns, last, size);
    if (rows.length === 0) {
      break;
    }
    const parameters = rows.flatMap((row) =>
      row.values.map((value, index) => convert(value, target.get(columns[index]) as TargetColumn, replaced)),
    );
    await insertRows(queryRunner, table, columns, parameters);
    last = rows[rows.length - 1].rowid;
  }
  const found = (await queryRunner.query(`SELECT count(*) AS n FROM "${table}"`)) as { n: string }[];
  const actual = Number(found[0].n);
  if (actual !== expected) {
    throw failure(`The table ${table} has ${expected} rows in SQLite and ${actual} in PostgreSQL after the copy.`);
  }
  logger.log(`Copied ${actual} rows of ${table}; ${replaced.count} characters replaced.`);
  return columns;
}

/** Sets each copied identity column's sequence to its largest value, so new rows continue after the copied ones. */
async function continueSequences(
  queryRunner: QueryRunner,
  table: string,
  columns: string[],
  target: Map<string, TargetColumn>,
): Promise<void> {
  for (const column of columns.filter((name) => target.get(name)?.identity)) {
    await queryRunner.query(
      `SELECT setval(pg_get_serial_sequence($1, $2), max("${column}")) FROM "${table}" HAVING count(*) > 0`,
      [`"${table}"`, column],
    );
  }
}

/** Copies every table of the reader into the PostgreSQL table of the same name, in rowid order and in batches. */
export async function copyTables(reader: TableReader, queryRunner: QueryRunner, logger: Logger): Promise<void> {
  const targets = await targetColumns(queryRunner);
  for (const table of await reader.tables()) {
    const target = targets.get(table) ?? new Map<string, TargetColumn>();
    const columns = await copyTable(reader, queryRunner, table, target, logger);
    await continueSequences(queryRunner, table, columns, target);
  }
}
