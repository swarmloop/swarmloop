import type { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { inOperation, onOperationEnd } from '../core/runtime/operation';
import type { OperationKind, OperationReport } from '../core/runtime/operation';
import { judge, type BudgetFinding } from '../history/database/query-budget';
import { installQueryCount, type CountedStatement } from '../history/database/query-count';
import { queryPlan } from '../history/database/query-plan.spec-helpers';
import { settleAll } from './settle-wait';

/**
 * Runs `fn` and gives back every statement any client of the data source's pool finished meanwhile. It settles first:
 * the work a spec started before, such as the read of a run's waits that a run insert queues, ends before counting
 * starts, so the count holds what `fn` sends and nothing that was already running. A spec that holds work on purpose
 * while it counts gives the wait that leaves it alone as `settle`.
 */
export async function measureStatements<T>(
  dataSource: DataSource,
  fn: () => Promise<T>,
  settle: () => Promise<void> = settleAll,
): Promise<{ result: T; counted: CountedStatement[] }> {
  await settle();
  const counted: CountedStatement[] = [];
  const stop = installQueryCount(dataSource).tap((statement) => counted.push(statement));
  try {
    return { result: await fn(), counted };
  } finally {
    stop();
  }
}

export interface QueryCount<T> {
  result: T;
  statements: number;
  /** The rows the statements returned, summed. */
  rows: number;
  /** The SQL of every statement run, in order. */
  sources: string[];
  /** The operations that ended while `fn` ran and went over their budget or broke a repeat rule. */
  findings: { operation: string; findings: BudgetFinding[] }[];
}

/**
 * Runs `fn` and counts every statement of the application's database meanwhile, the work a request or a socket message
 * of `fn` starts in the server included. An operation is judged when it ends, so `fn` waits for the answer it asks for.
 */
export async function countQueries<T>(
  app: Pick<INestApplication, 'get'>,
  fn: () => Promise<T>,
): Promise<QueryCount<T>> {
  const findings: QueryCount<T>['findings'] = [];
  const stop = onOperationEnd((report) => {
    const found = judge(report);
    if (found.length > 0) findings.push({ operation: report.name, findings: found });
  });
  try {
    const { result, counted } = await measureStatements(app.get(DataSource, { strict: false }), fn);
    const rows = counted.reduce((sum, statement) => sum + statement.rows, 0);
    return { result, statements: counted.length, rows, sources: counted.map((statement) => statement.text), findings };
  } finally {
    stop();
  }
}

/** Runs `work` inside an operation of its own and gives back its result and the report that operation ended with. */
export async function reportOf<T>(
  spec: { kind: OperationKind; name: string },
  work: () => Promise<T>,
): Promise<{ result: T; report: OperationReport }> {
  let report: OperationReport | undefined;
  const stop = onOperationEnd((ended) => {
    if (ended.kind === spec.kind && ended.name === spec.name) report = ended;
  });
  try {
    const result = await inOperation(spec, work);
    return { result, report: report! };
  } finally {
    stop();
  }
}

/**
 * Resolves with the report of the first operation named `name` that ends, and then stops listening. A request ends on
 * its response's close, which can come after the client has its answer, so a spec calls this before it sends the request
 * and awaits it inside the `fn` of `countQueries`.
 */
export function operationEnded(name: string): Promise<OperationReport> {
  return new Promise((resolve) => {
    const stop = onOperationEnd((report) => {
      if (report.name !== name) return;
      stop();
      resolve(report);
    });
  });
}

/** One SELECT that `fn` sent, with the plan PostgreSQL gives it for the values it was sent with. */
interface PlannedStatement {
  text: string;
  indexes: string[];
  /** The tables the plan scans one row after the other, with sequential scans off: a table no index serves. */
  sequentialScans: string[];
  /** The rows its scans visit when it runs. */
  visited: number;
  /** The shared blocks it reads when it runs, hits and reads together. */
  blocks: number;
  /** The index levels its seeks descend: the part of its blocks that the height of a tree adds. */
  descended: number;
}

const READ = /^\s*(SELECT|WITH)\b/i;
const WRITES = /\b(INSERT INTO|UPDATE|DELETE FROM)\b/i;

/**
 * Runs `fn` and plans every different read of the application's database it sent, each with the values it was sent
 * with. A statement is planned once however many times it ran.
 */
export async function plannedStatements<T>(
  app: Pick<INestApplication, 'get'>,
  fn: () => Promise<T>,
): Promise<{ result: T; planned: PlannedStatement[] }> {
  const dataSource = app.get(DataSource, { strict: false });
  const { result, counted } = await measureStatements(dataSource, fn);
  const seen = new Set<string>();
  const planned: PlannedStatement[] = [];
  for (const statement of counted) {
    if (!READ.test(statement.text) || WRITES.test(statement.text) || seen.has(statement.text)) continue;
    seen.add(statement.text);
    planned.push({ text: statement.text, ...(await queryPlan(dataSource, statement.text, statement.values)) });
  }
  return { result, planned };
}
