import { AsyncLocalStorage } from 'async_hooks';
import { backgroundWork, type WorkOwner } from './background-work';

interface KeyedQueueOptions {
  /** The name of the queue's owner in the register of background work; a default name when none is given. */
  owner?: string;
  /** A run made inside a held section of the same key runs at once instead of waiting for it. */
  reentrant?: boolean;
}

/**
 * Runs work for one key one at a time, in call order. A failed work does not stop the next one, and its
 * caller gets the failure. A key keeps no record once its last work is done. With `reentrant`, a call made
 * inside a held section of the same key runs at once; the rule for its users is that a held section never
 * awaits work that runs in another async context on the same key.
 */
export class KeyedQueue<K = string> {
  private readonly tails = new Map<K, Promise<void>>();
  /** The token of the work that holds each key now (re-entrant queues only). */
  private readonly holders = new Map<K, symbol>();
  /** The tokens of the sections the current async context holds, across every key (re-entrant queues only). */
  private readonly held = new AsyncLocalStorage<ReadonlySet<symbol>>();
  private readonly work: WorkOwner;

  constructor(private readonly options: KeyedQueueOptions = {}) {
    this.work = backgroundWork.owner(options.owner ?? 'KeyedQueue');
  }

  /** How many keys have work that is not done. */
  pending(): number {
    return this.tails.size;
  }

  /** Resolves when all the work of this queue has ended, work queued meanwhile included, whether it failed or not. */
  idle(): Promise<void> {
    return this.work.settled();
  }

  run<T>(key: K, work: () => Promise<T>): Promise<T> {
    if (!this.options.reentrant) return this.enqueue(key, work);
    const held = this.held.getStore() ?? new Set<symbol>();
    const holder = this.holders.get(key);
    if (holder !== undefined && held.has(holder)) return this.work.track(work());
    const token = Symbol('keyed-queue');
    return this.enqueue(key, async () => {
      this.holders.set(key, token);
      try {
        return await this.held.run(new Set([...held, token]), work);
      } finally {
        if (this.holders.get(key) === token) this.holders.delete(key);
      }
    });
  }

  private enqueue<T>(key: K, work: () => Promise<T>): Promise<T> {
    const result = (this.tails.get(key) ?? Promise.resolve()).then(work);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(key, tail);
    void this.work.track(
      tail.then(() => {
        if (this.tails.get(key) === tail) this.tails.delete(key);
      }),
    );
    return result;
  }
}
