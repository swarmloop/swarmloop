import { EventSubscriber } from 'typeorm';
import type {
  EntityManager,
  EntitySubscriberInterface,
  QueryRunner,
  TransactionCommitEvent,
  TransactionRollbackEvent,
} from 'typeorm';
import { heldDaysOf } from './held-days';

/** The quarters written in the open transaction of each query runner, until its outermost commit or rollback. */
const noted = new WeakMap<QueryRunner, Set<string>>();

/**
 * Notes that a write touched a quarter. In a transaction its held days are dropped after the outermost commit, never
 * before, so a read in the middle cannot hold the old sum; without a transaction they are dropped at once.
 */
export function noteQuarter(manager: EntityManager, quarterAt: string): void {
  const runner = manager.queryRunner;
  if (!runner?.isTransactionActive) {
    heldDaysOf(manager.connection).drop(quarterAt);
    return;
  }
  const quarters = noted.get(runner) ?? new Set<string>();
  quarters.add(quarterAt);
  noted.set(runner, quarters);
}

/** Drops the held days of the quarters a transaction wrote once it commits, and forgets them when it rolls back. */
@EventSubscriber()
export class QuarterCommitSubscriber implements EntitySubscriberInterface {
  afterTransactionCommit(event: TransactionCommitEvent): void {
    if (event.queryRunner.isTransactionActive) return;
    const held = heldDaysOf(event.connection);
    for (const quarterAt of noted.get(event.queryRunner) ?? []) held.drop(quarterAt);
    noted.delete(event.queryRunner);
  }

  afterTransactionRollback(event: TransactionRollbackEvent): void {
    if (!event.queryRunner.isTransactionActive) noted.delete(event.queryRunner);
  }
}
