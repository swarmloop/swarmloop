import { DataSource, type EntityManager, type ObjectLiteral, type QueryResult } from 'typeorm';
import { postgresText } from './postgres-text';

type Target = EntityManager | DataSource;

/** A string, or the strings of a list, with U+0000 replaced, because PostgreSQL text cannot hold it. */
function cleanValue(value: unknown): unknown {
  if (typeof value === 'string') return postgresText(value);
  return Array.isArray(value) ? value.map(cleanValue) : value;
}

/** Cleans every string and binds every number as a list of one, so the text of a statement does not change with its values. */
function prepare(sql: string, params: ObjectLiteral): [string, ObjectLiteral] {
  const bound = Object.fromEntries(Object.entries(params).map(([key, value]) => [key, cleanValue(value)]));
  const text = sql.replace(/(?<!:):(\w+)/g, (full, key: string) => {
    if (typeof params[key] !== 'number') return full;
    bound[key] = [params[key]];
    return `:...${key}`;
  });
  return [text, bound];
}

/** Runs a statement with named parameters (:name, :...list) and gives TypeORM's structured result. */
async function run(target: Target, sql: string, params: ObjectLiteral): Promise<QueryResult> {
  const dataSource = target instanceof DataSource ? target : target.connection;
  const [bindable, bound] = prepare(sql, params);
  const [text, values] = dataSource.driver.escapeQueryWithParameters(bindable, bound, {});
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
