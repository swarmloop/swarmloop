import { EventSubscriber } from 'typeorm';
import type {
  DataSource,
  EntityManager,
  EntitySubscriberInterface,
  QueryRunner,
  TransactionCommitEvent,
  TransactionRollbackEvent,
} from 'typeorm';

/** The kept peaks and CPU averages of one key, the newest last. */
export interface KeptRow {
  peaks: number[];
  cpus: number[];
}

/**
 * A copy of the rows of `kept_needs`, held after one read and dropped when a visit end writes the key. A key with no row
 * is held as an empty one, so it is not read again at every start.
 */
class HeldNeeds {
  private readonly rows = new Map<string, KeptRow>();
  private dropCount = 0;

  /** How many drops happened; a read compares it before and after its statement. */
  get drops(): number {
    return this.dropCount;
  }

  held(id: string): KeptRow | undefined {
    return this.rows.get(id);
  }

  /** Holds every given key, an empty one too, unless a drop happened since `dropsAtStart`. */
  hold(entries: ReadonlyMap<string, KeptRow>, dropsAtStart: number): void {
    if (dropsAtStart !== this.dropCount) return;
    for (const [id, row] of entries) this.rows.set(id, row);
  }

  drop(ids: Iterable<string>): void {
    for (const id of ids) this.rows.delete(id);
    this.dropCount += 1;
  }
}

const copies = new WeakMap<DataSource, HeldNeeds>();

/** The one copy of the held needs of a database connection; a new connection (a test app, a restart) starts empty. */
export function heldNeedsOf(dataSource: DataSource): HeldNeeds {
  const found = copies.get(dataSource) ?? new HeldNeeds();
  copies.set(dataSource, found);
  return found;
}

/** The keys written in the open transaction of each query runner, until its outermost commit or rollback. */
const noted = new WeakMap<QueryRunner, Set<string>>();

/**
 * Notes that a write touched keys. In a transaction their held rows are dropped after the outermost commit, never
 * before, so a read in the middle cannot hold the old row; without a transaction they are dropped at once.
 */
export function noteKeptWrite(manager: EntityManager, ids: readonly string[]): void {
  const runner = manager.queryRunner;
  if (!runner?.isTransactionActive) {
    heldNeedsOf(manager.connection).drop(ids);
    return;
  }
  const keys = noted.get(runner) ?? new Set<string>();
  for (const id of ids) keys.add(id);
  noted.set(runner, keys);
}

/** Drops the held rows of the keys a transaction wrote once it commits, and forgets them when it rolls back. */
@EventSubscriber()
export class KeptNeedsCommitSubscriber implements EntitySubscriberInterface {
  afterTransactionCommit(event: TransactionCommitEvent): void {
    if (event.queryRunner.isTransactionActive) return;
    const ids = noted.get(event.queryRunner);
    if (ids) heldNeedsOf(event.connection).drop(ids);
    noted.delete(event.queryRunner);
  }

  afterTransactionRollback(event: TransactionRollbackEvent): void {
    if (!event.queryRunner.isTransactionActive) noted.delete(event.queryRunner);
  }
}
