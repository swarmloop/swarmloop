import type { DataSource, EntityManager } from 'typeorm';

const tails = new WeakMap<DataSource, Promise<unknown>>();

/** One transaction at a time per connection, which the run writes rely on: each sees the rows as the one before left them. */
export function transaction<T>(dataSource: DataSource, work: (manager: EntityManager) => Promise<T>): Promise<T> {
  const run = (tails.get(dataSource) ?? Promise.resolve()).then(() => dataSource.transaction(work));
  tails.set(
    dataSource,
    run.catch(() => undefined),
  );
  return run;
}
