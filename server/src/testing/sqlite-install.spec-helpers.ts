import 'reflect-metadata';
import { mkdirSync } from 'fs';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { migrations } from '../history/migrations';
import { sqliteMigrationOptions } from '../history/migrations/sqlite-options';

export type InstallValue = string | number | Buffer | null;
export type InstallRow = Record<string, InstallValue>;

export interface OldInstall {
  /** The SQLite file of the install. */
  file: string;
  /** The rows inserted into every table, by table name. */
  rows: Record<string, InstallRow[]>;
}

interface TableColumn {
  name: string;
  type: string;
  notnull: number;
  pk: number;
}

const ROWS_PER_TABLE = 3;
/** The row whose nullable columns stay NULL. */
const NULL_ROW = 2;

function isInteger(type: string): boolean {
  return /int|bool/i.test(type);
}

function valueFor(table: string, column: TableColumn, row: number): InstallValue {
  const type = column.type.toLowerCase();
  if (isInteger(type)) {
    return /bool/.test(type) ? row % 2 : row;
  }
  if (/float|real|double/.test(type)) {
    return row + 0.5;
  }
  if (/blob/.test(type)) {
    return Buffer.from([0, row, 255]);
  }
  return `${table}_${column.name}_${row}`;
}

function rowFor(table: string, columns: TableColumn[], row: number): InstallRow {
  const values: InstallRow = {};
  for (const column of columns) {
    values[column.name] =
      row === NULL_ROW && column.notnull === 0 && column.pk === 0 ? null : valueFor(table, column, row);
  }
  return values;
}

/** Puts a U+0000 into the first text column of the first row that has one, so a move has to replace it. */
function withNul(rows: Record<string, InstallRow[]>, columns: Record<string, TableColumn[]>): void {
  for (const [table, list] of Object.entries(columns)) {
    const text = list.find(
      (column) => column.pk === 0 && !isInteger(column.type) && !/float|real|double|blob/i.test(column.type),
    );
    if (text) {
      rows[table][0][text.name] = `before\u0000after`;
      return;
    }
  }
}

/**
 * Builds an old install's data folder: `<root>/data/swarmloop.sqlite` migrated through the frozen SQLite list (all of
 * it, or up to and including the migration class named by `upTo`), with a few rows in every table.
 */
export async function oldInstall(root: string, options: { upTo?: string } = {}): Promise<OldInstall> {
  mkdirSync(join(root, 'data'), { recursive: true });
  const file = join(root, 'data', 'swarmloop.sqlite');
  const base = sqliteMigrationOptions(file);
  const upTo = options.upTo;
  const listed =
    upTo === undefined ? migrations : migrations.slice(0, migrations.findIndex((m) => m.name === upTo) + 1);
  const dataSource = await new DataSource({ ...base, migrations: listed }).initialize();
  try {
    const tables: { name: string }[] = await dataSource.query(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('migrations', 'sqlite_sequence') AND name NOT LIKE 'sqlite_%' ORDER BY name`,
    );
    const rows: Record<string, InstallRow[]> = {};
    const columns: Record<string, TableColumn[]> = {};
    for (const { name } of tables) {
      columns[name] = await dataSource.query(`PRAGMA table_info("${name}")`);
      rows[name] = Array.from({ length: ROWS_PER_TABLE }, (_, index) => rowFor(name, columns[name], index + 1));
    }
    withNul(rows, columns);
    for (const [table, list] of Object.entries(rows)) {
      for (const row of list) {
        const names = Object.keys(row);
        await dataSource.query(
          `INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
          Object.values(row),
        );
      }
    }
    return { file, rows };
  } finally {
    await dataSource.destroy();
  }
}
