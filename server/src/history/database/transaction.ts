import type { DataSource, EntityManager } from 'typeorm';
import { isUniqueViolation } from './driver-errors';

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

/**
 * Runs an insert that may break a unique index: true when it stored, false when the index refused it. A refused statement
 * aborts a PostgreSQL transaction, so the insert runs in a savepoint of its own and the transaction around it stays usable.
 */
export async function insertedOnce(
  manager: EntityManager,
  insert: (inner: EntityManager) => Promise<unknown>,
): Promise<boolean> {
  try {
    await manager.transaction(insert);
    return true;
  } catch (error) {
    if (isUniqueViolation(error)) return false;
    throw error;
  }
}
