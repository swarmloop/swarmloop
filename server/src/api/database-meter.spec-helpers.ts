import type { DataSource } from 'typeorm';

interface PoolClient {
  query: (...args: unknown[]) => unknown;
}

interface Pool {
  connect: (...args: unknown[]) => unknown;
}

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

/** The SQL text of a `query` call: its first argument is the text or a config object with `text`. */
function sourceOf(first: unknown): string {
  return typeof first === 'string' ? first : ((first as { text?: string }).text ?? '');
}

/** The rows of a `pg` result. */
function resultRows(result: unknown): unknown {
  return (result as { rows?: unknown } | undefined)?.rows;
}

/** How many rows a `pg` result returned; a multi-statement query gives a list of results. */
function rowCount(result: unknown): number {
  if (Array.isArray(result)) return result.reduce((sum: number, one) => sum + rowCount(one), 0);
  const rows = resultRows(result);
  return Array.isArray(rows) ? rows.length : 0;
}

/**
 * Wraps the test database's connection pool so that, inside `measure`, every statement a client runs and every string
 * the database returns is recorded. Install it before the first query: it stays on until the database closes.
 */
export function meterDatabase(data: DataSource): DatabaseMeter {
  const pool = (data.driver as unknown as { master: Pool }).master;
  const realConnect = pool.connect.bind(pool);
  const metered = new WeakSet<object>();
  let counting = false;
  let sources: string[] = [];
  let strings: string[] = [];
  let rows = 0;

  function record(source: string, result: unknown): void {
    sources.push(source);
    rows += rowCount(result);
    for (const text of rowsStrings(resultRows(result))) {
      strings.push(text);
    }
  }

  function wrapClient(client: PoolClient): void {
    if (metered.has(client)) return;
    metered.add(client);
    const realQuery = client.query.bind(client);
    client.query = (...args: unknown[]) => {
      if (!counting) return realQuery(...args);
      const source = sourceOf(args[0]);
      const last = args.length - 1;
      if (typeof args[last] === 'function') {
        const done = args[last] as (error: unknown, result: unknown) => void;
        args[last] = (error: unknown, result: unknown) => {
          if (!error) record(source, result);
          done(error, result);
        };
        return realQuery(...args);
      }
      return (realQuery(...args) as Promise<unknown>).then((result) => {
        record(source, result);
        return result;
      });
    };
  }

  pool.connect = (...args: unknown[]) => {
    const done = args[0];
    if (typeof done !== 'function') {
      return (realConnect() as Promise<PoolClient>).then((client) => {
        wrapClient(client);
        return client;
      });
    }
    return realConnect((error: unknown, client: PoolClient | undefined, release: unknown) => {
      if (client) wrapClient(client);
      (done as (...rest: unknown[]) => void)(error, client, release);
    });
  };

  return {
    async measure(callback) {
      sources = [];
      strings = [];
      rows = 0;
      counting = true;
      try {
        const result = await callback();
        const characters = strings.reduce((sum, value) => sum + value.length, 0);
        return { result, statements: sources.length, rows, characters, sources, strings };
      } finally {
        counting = false;
      }
    },
  };
}
