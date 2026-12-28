import type { BacklogChange, LiveChange } from '../../live/change';

/** Whether a batch of changes moves what the held reads count. */
type MovesRange = (changes: LiveChange[], backlogChanges: BacklogChange[]) => boolean;

/** Whether a batch that moves the reads moves the read of this key; every key when none is given. */
type MovesKey = (key: string) => boolean;

/** A read under way: its key, and whether a batch that moved it came in while it was made. */
interface PendingRead {
  key: string;
  stale: boolean;
}

/**
 * The reads of a range that a watch holds between live changes, by key (a query and its range start). A batch that the
 * rule says moves what the reads count drops the held reads of the keys it moves, and a read under way for such a key is
 * returned to its caller but not kept.
 */
export class HeldRange<T> {
  private readonly held = new Map<string, T>();
  private readonly asked = new Set<string>();
  private readonly pending = new Set<PendingRead>();

  constructor(private readonly movesRange: MovesRange) {}

  /** Lays a batch of changes over the held reads: when it moves them, the held reads of the moved keys are dropped. */
  observe(changes: LiveChange[], backlogChanges: BacklogChange[], movesKey: MovesKey = () => true): void {
    if (!this.movesRange(changes, backlogChanges)) return;
    for (const key of this.held.keys()) {
      if (movesKey(key)) this.held.delete(key);
    }
    for (const read of this.pending) {
      if (movesKey(read.key)) read.stale = true;
    }
  }

  /** Drops every held read, as when no watch is left. */
  clear(): void {
    this.held.clear();
  }

  /** The held read of the key, else a new one, kept unless a change moved its key while it was made. */
  async of(key: string, read: () => Promise<T>): Promise<T> {
    this.asked.add(key);
    const held = this.held.get(key);
    if (held !== undefined) return held;
    const pending: PendingRead = { key, stale: false };
    this.pending.add(pending);
    try {
      const found = await read();
      if (!pending.stale) this.held.set(key, found);
      return found;
    } finally {
      this.pending.delete(pending);
    }
  }

  /** A pass of answers ended: the reads it did not ask for (a range that moved on) are dropped. */
  endPass(): void {
    for (const key of this.held.keys()) {
      if (!this.asked.has(key)) this.held.delete(key);
    }
    this.asked.clear();
  }
}
