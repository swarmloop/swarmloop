import type { DataSource } from 'typeorm';
import { measureStatements } from '../testing/query-count.spec-helpers';

export interface Measure<T> {
  result: T;
  statements: number;
  /** The rows the statements returned, summed. */
  rows: number;
  characters: number;
  /** The SQL of every statement run, in order. */
  sources: string[];
  /** Every string value the database returned. */
  strings: string[];
}

export interface DatabaseMeter {
  measure<T>(callback: () => Promise<T>): Promise<Measure<T>>;
}

/** The string values of one row: an object, an array from raw mode, or a plucked value. */
function rowStrings(row: unknown): string[] {
  if (typeof row === 'string') {
    return [row];
  }
  if (row === null || typeof row !== 'object') {
    return [];
  }
  return Object.values(row).filter((value): value is string => typeof value === 'string');
}

/** The string values in a list of rows or in one row. */
function rowsStrings(rows: unknown): string[] {
  return Array.isArray(rows) ? rows.flatMap(rowStrings) : rowStrings(rows);
}

/**
 * Counts, inside `measure`, every statement a client of the database's pool runs and every string the database
 * returns. It reads the one counter of the database door, installed once for the pool: it stays on until the database closes.
 * Before each measure it settles the background work, or waits as `settle` says.
 */
export function meterDatabase(data: DataSource, settle?: () => Promise<void>): DatabaseMeter {
  return {
    async measure(callback) {
      const { result, counted } = await measureStatements(data, callback, settle);
      const strings = counted.flatMap((statement) => rowsStrings(statement.resultRows));
      return {
        result,
        statements: counted.length,
        rows: counted.reduce((sum, statement) => sum + statement.rows, 0),
        characters: strings.reduce((sum, value) => sum + value.length, 0),
        sources: counted.map((statement) => statement.text),
        strings,
      };
    },
  };
}
