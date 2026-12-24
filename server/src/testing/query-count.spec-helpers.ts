import type { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { onOperationEnd } from '../core/runtime/operation';
import { judge, type BudgetFinding } from '../history/database/query-budget';
import { installQueryCount, type CountedStatement } from '../history/database/query-count';

/** Runs `fn` and gives back every statement any client of the data source's pool finished meanwhile. */
export async function measureStatements<T>(
  dataSource: DataSource,
  fn: () => Promise<T>,
): Promise<{ result: T; counted: CountedStatement[] }> {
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
