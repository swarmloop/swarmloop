import { types } from 'pg';

const INT8 = 20;
const NUMERIC = 1700;

let installed = false;

/**
 * pg returns int8 and numeric as strings, so a count, a sum or an average would not be a number. Every figure the
 * server reads stays a JavaScript number, as SQLite gave it; the ids and sizes of this server are far below 2^53.
 * Installed once, where the data source options are built.
 */
export function installPostgresTypes(): void {
  if (installed) return;
  installed = true;
  types.setTypeParser(INT8, Number);
  types.setTypeParser(NUMERIC, Number);
}
