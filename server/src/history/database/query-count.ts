import { Logger } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { SystemClock, type Clock } from '../../core/clock';
import { currentOperations, onOperationEnd, recordStatement, type OperationReport } from '../../core/runtime/operation';
import { BudgetWarnings } from './budget-warnings';
import { budgetOf, judge, type BudgetFinding } from './query-budget';

interface PoolClient {
  query: (...args: unknown[]) => unknown;
}

interface Pool {
  connect: (...args: unknown[]) => unknown;
}

/** One statement a pool client finished, as `pg` answered it. */
export interface CountedStatement {
  text: string;
  /** The values the statement was sent with, for a reader that plans it. They are never logged. */
  values: unknown[];
  rows: number;
  /** The rows `pg` returned, for a reader that looks at what came back. */
  resultRows: unknown;
}

type CountedListener = (statement: CountedStatement) => void;

interface QueryCounter {
  /** Calls `listener` with every statement, and the values it was sent with, of the work that asks the pool for a client from now on. Returns the function that stops it. */
  tap(listener: CountedListener): () => void;
}

const logger = new Logger('QueryCount');
const counters = new WeakMap<object, QueryCounter>();
const wrapped = new WeakSet<object>();
let judging = false;
/** The record of the pool installed last: the one clock that decides which breaches are written. */
let warnings = new BudgetWarnings(new SystemClock());

/** The SQL text of a `query` call: its first argument is the text or a config object with `text`. */
function sourceOf(first: unknown): string {
  return typeof first === 'string' ? first : ((first as { text?: string }).text ?? '');
}

/** The values of a `query` call: the second argument, or the `values` of its config object. */
function valuesOf(args: unknown[]): unknown {
  const config = args[0] as { values?: unknown } | string;
  return Array.isArray(args[1]) ? args[1] : typeof config === 'object' ? config.values : undefined;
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

function isPromise(value: unknown): value is Promise<unknown> {
  return typeof (value as { then?: unknown } | undefined)?.then === 'function';
}

/** Called when a client sends a statement; the function it returns hears the statement if it succeeds. */
type Hear = (client: PoolClient) => (text: string, values: unknown, result: unknown) => void;

/** Wraps one client's `query`, in its callback and promise forms, once. */
function wrapClient(client: PoolClient, hear: Hear): void {
  if (wrapped.has(client)) return;
  wrapped.add(client);
  const realQuery = client.query.bind(client);
  client.query = (...args: unknown[]) => {
    const text = sourceOf(args[0]);
    const values = valuesOf(args);
    const capture = currentOperations();
    const done = hear(client);
    const finished = (result: unknown): void => {
      recordStatement(capture, { text, values, rows: rowCount(result) });
      done(text, values, result);
    };
    const last = args.length - 1;
    if (typeof args[last] === 'function') {
      const callback = args[last] as (error: unknown, result: unknown) => void;
      args[last] = (error: unknown, result: unknown) => {
        if (!error) finished(result);
        callback(error, result);
      };
      return realQuery(...args);
    }
    const pending = realQuery(...args);
    return isPromise(pending)
      ? pending.then((result) => {
          finished(result);
          return result;
        })
      : pending;
  };
}

function statementTexts(report: OperationReport): string[] {
  const sent = new Map<string, number>();
  for (const { text } of report.statements) {
    sent.set(text, (sent.get(text) ?? 0) + 1);
  }
  return [...sent].map(([text, count]) => `  ${count} x ${text}`);
}

function findingText(finding: BudgetFinding): string {
  if (finding.rule === 'over budget') return `over budget: ${finding.count} queries, ${finding.limit} allowed`;
  return `${finding.rule}, ${finding.count} times: ${finding.text}`;
}

/** The warning of an operation over its budget: its counts and the statement texts, never a value. `since` counts the breaches since its last line. */
function warnOf(report: OperationReport, findings: BudgetFinding[], since: number): string {
  const limit = budgetOf(report);
  return [
    `Operation "${report.name}" (${report.kind}) sent ${report.statements.length} queries, limit ${limit ?? 'none'}.`,
    ...(since > 0 ? [`Breaches since the last line: ${since}.`] : []),
    ...findings.map((finding) => `Finding: ${findingText(finding)}`),
    'Statements:',
    ...statementTexts(report),
  ].join('\n');
}

function judgeEnded(report: OperationReport): void {
  const findings = judge(report);
  if (findings.length === 0) return;
  const since = warnings.take(report.name, findings);
  if (since !== null) logger.warn(warnOf(report, findings, since));
}

/**
 * Counts every statement of every client of the data source's pool under the operations open when it was sent, and
 * judges each operation when it ends, and writes a breach once an hour for each operation and its findings by the clock
 * of the pool installed last. Once for each pool: a second call returns the counter the first one made.
 */
export function installQueryCount(dataSource: DataSource, clock: Clock = new SystemClock()): QueryCounter {
  const pool = (dataSource.driver as unknown as { master: Pool }).master;
  const known = counters.get(pool);
  if (known) return known;
  warnings = new BudgetWarnings(clock);
  if (!judging) {
    judging = true;
    onOperationEnd(judgeEnded);
  }
  const listeners = new Set<CountedListener>();
  // A tap hears the work whose connection was asked for after it started: a statement already waiting for its client is none of its work.
  const heardAt = new WeakMap<object, CountedListener[]>();
  const hear: Hear = (client) => {
    const heard = heardAt.get(client) ?? [];
    return (text, values, result) => {
      for (const listener of heard) {
        listener({
          text,
          values: Array.isArray(values) ? values : [],
          rows: rowCount(result),
          resultRows: resultRows(result),
        });
      }
    };
  };
  const realConnect = pool.connect.bind(pool);
  pool.connect = (...args: unknown[]) => {
    const done = args[0];
    const heard = [...listeners];
    const take = (client: PoolClient): void => {
      wrapClient(client, hear);
      heardAt.set(client, heard);
    };
    if (typeof done !== 'function') {
      return (realConnect() as Promise<PoolClient>).then((client) => {
        take(client);
        return client;
      });
    }
    return realConnect((error: unknown, client: PoolClient | undefined, release: unknown) => {
      if (client) take(client);
      (done as (...rest: unknown[]) => void)(error, client, release);
    });
  };
  const counter: QueryCounter = {
    tap(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  counters.set(pool, counter);
  return counter;
}
