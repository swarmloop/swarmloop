import type { DataSource } from 'typeorm';

/** Records every statement the data source sends from now on. `stop` restores the driver and gives the statements. */
export async function meterSql(dataSource: DataSource): Promise<() => string[]> {
  const runner = dataSource.createQueryRunner();
  const prototype = Object.getPrototypeOf(runner) as { query: (sql: string, parameters?: unknown[]) => unknown };
  await runner.release();
  const sent: string[] = [];
  const original = prototype.query;
  const spy = jest.spyOn(prototype, 'query').mockImplementation(function (
    this: unknown,
    sql: string,
    parameters?: unknown[],
    ...rest: unknown[]
  ) {
    sent.push(sql);
    return (original as (...args: unknown[]) => unknown).call(this, sql, parameters, ...rest);
  });
  return () => {
    spy.mockRestore();
    return sent;
  };
}
