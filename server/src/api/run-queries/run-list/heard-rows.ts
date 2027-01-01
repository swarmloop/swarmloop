import type { LiveChange } from '../../../live/change';
import { listedRunOf, type ListedRun } from '../../../history/runs/reads/listed-runs';
import { storedRowOf } from '../../../history/runs/run-read';

/**
 * The run rows that changes carried, so the list reads them again for nothing. A row is taken only for a run whose
 * every change since the last re-read carried one: any other change may have written columns the row does not show.
 */
export class HeardRows {
  private readonly rows = new Map<string, ListedRun>();
  private readonly unheard = new Set<string>();

  /** Notes a change: the row it carries, or that the run changed in a way no row shows. */
  hear(change: LiveChange): void {
    // A status change writes no run row, so the row held for its run is still the one the list shows.
    if (change.kind === 'status') return;
    const row = storedRowOf(change);
    if (row) this.rows.set(change.key, listedRunOf(row));
    else this.unheard.add(change.key);
  }

  /** Notes that the run changed in a way no row shows. */
  missed(key: string): void {
    this.unheard.add(key);
  }

  /** The rows held for `keys`, and the keys that need a read. Everything held for `keys` is dropped. */
  take(keys: readonly string[]): { heard: ListedRun[]; unread: string[] } {
    const heard: ListedRun[] = [];
    const unread: string[] = [];
    for (const key of keys) {
      const row = this.rows.get(key);
      if (row && !this.unheard.has(key)) heard.push(row);
      else unread.push(key);
      this.rows.delete(key);
      this.unheard.delete(key);
    }
    return { heard, unread };
  }
}
