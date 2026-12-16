import { DataSource, type EntityManager, type ObjectLiteral, type QueryResult } from 'typeorm';

type Target = EntityManager | DataSource;

/** Runs a statement with named parameters (:name, :...list) and gives TypeORM's structured result. */
async function run(target: Target, sql: string, params: ObjectLiteral): Promise<QueryResult> {
  const dataSource = target instanceof DataSource ? target : target.connection;
  const [text, values] = dataSource.driver.escapeQueryWithParameters(sql, params, {});
  const inherited = target instanceof DataSource ? undefined : target.queryRunner;
  const runner = inherited ?? dataSource.createQueryRunner();
  try {
    return await runner.query(text, values, true);
  } finally {
    if (!inherited) await runner.release();
  }
}

/** The records a read statement returns. */
export async function rows<T = Record<string, unknown>>(
  target: Target,
  sql: string,
  params: ObjectLiteral = {},
): Promise<T[]> {
  return ((await run(target, sql, params)).records ?? []) as T[];
}

/** Runs a write statement and says how many rows it changed. */
export async function write(target: Target, sql: string, params: ObjectLiteral = {}): Promise<{ affected: number }> {
  return { affected: (await run(target, sql, params)).affected ?? 0 };
}
