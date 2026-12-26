import type { BacklogChange, LiveChange } from '../../live/change';

/** Whether a batch of changes moves what the held reads count. */
type MovesRange = (changes: LiveChange[], backlogChanges: BacklogChange[]) => boolean;

/**
 * The reads of a range that a watch holds between live changes, by key (a query and its range start). A batch that the
 * rule says moves what the reads count drops them, and a read that began before such a batch is not kept.
 */
export class HeldRange<T> {
  private readonly held = new Map<string, T>();
  private readonly asked = new Set<string>();
  private moves = 0;

  constructor(private readonly movesRange: MovesRange) {}

  /** Lays a batch of changes over the held reads: when it moves them, they are dropped and a read under way keeps its answer to itself. */
  observe(changes: LiveChange[], backlogChanges: BacklogChange[]): void {
    if (!this.movesRange(changes, backlogChanges)) return;
    this.moves += 1;
    this.held.clear();
  }

  /** Drops every held read, as when no watch is left. */
  clear(): void {
    this.held.clear();
  }

  /** The held read of the key, else a new one, kept unless a change moved the reads while it was made. */
  async of(key: string, read: () => Promise<T>): Promise<T> {
    this.asked.add(key);
    const held = this.held.get(key);
    if (held !== undefined) return held;
    const moves = this.moves;
    const found = await read();
    if (moves === this.moves) this.held.set(key, found);
    return found;
  }

  /** A pass of answers ended: the reads it did not ask for (a range that moved on) are dropped. */
  endPass(): void {
    for (const key of this.held.keys()) {
      if (!this.asked.has(key)) this.held.delete(key);
    }
    this.asked.clear();
  }
}
