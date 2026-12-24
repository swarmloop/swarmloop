import type { ReadinessItem, ReadinessPart, ReadinessView } from '../contract/views/readiness';
import { namedItems, type WatchChange } from '../live/change';
import type { LiveWatches, WatchResult } from '../live/watch-registry';
import { RebuildTimer } from './rebuild-timer';

/** The item the watching person sees in place of the report's own: their own model credential. */
const OWN_ITEM = 'model-credential';

const differs = (before: ReadinessItem, after: ReadinessItem): boolean =>
  JSON.stringify(before) !== JSON.stringify(after);

/** The ids of the items a rebuild changed: new or different in the new report, or gone from the old one. */
export function changedIds(before: ReadinessView | null, after: ReadinessView): string[] {
  const held = new Map((before?.items ?? []).map((item) => [item.id, item]));
  const now = new Set(after.items.map((item) => item.id));
  const moved = after.items.filter((item) => {
    const old = held.get(item.id);
    return !old || differs(old, item);
  });
  return [...moved.map((item) => item.id), ...[...held.keys()].filter((id) => !now.has(id))];
}

/**
 * The watched readiness read of every login and the timer that rebuilds the report while somebody watches it.
 * A watcher gets the items its own rebuild named and its own model-credential item when that moved, with the time its result last changed.
 * A login whose result did not change gets nothing.
 */
export class ReadinessWatch {
  private readonly timer: RebuildTimer;

  constructor(
    private readonly watches: LiveWatches | undefined,
    periodMs: number,
    private readonly report: (login: string | null) => Promise<ReadinessView>,
    refresh: () => Promise<unknown>,
    private readonly now: () => string,
  ) {
    this.timer = new RebuildTimer(periodMs, () => this.watches?.watching('readiness') === true, refresh);
    this.watches?.define('readiness', {
      first: async (_query, login) => {
        this.timer.start();
        const view = await this.report(login);
        return { part: { items: { items: view.items }, changedAt: view.changedAt }, state: view };
      },
      next: (_query, login, state, changes) => this.next(login, state as ReadinessView, changes),
      whole: (state) => {
        const { items, changedAt } = state as ReadinessView;
        return { items: { items }, changedAt } satisfies ReadinessPart;
      },
      perLogin: true,
    });
  }

  /** Names the items a build changed to the watchers; a watcher whose own result did not change is sent nothing. */
  rebuilt(before: ReadinessView | null, after: ReadinessView): void {
    if (this.watches?.watching('readiness')) {
      void this.watches.refresh('readiness', undefined, [{ kind: 'items', ids: changedIds(before, after) }]);
    }
  }

  stop(): void {
    this.timer.stop();
  }

  private async next(
    login: string | null,
    held: ReadinessView,
    changes: readonly WatchChange[],
  ): Promise<WatchResult | null> {
    const view = await this.report(login);
    const named = namedItems(changes);
    const before = new Map(held.items.map((item) => [item.id, item]));
    const changed = view.items.filter((item) => {
      const old = before.get(item.id);
      return !old || ((named.has(item.id) || item.id === OWN_ITEM) && differs(old, item));
    });
    const now = new Set(view.items.map((item) => item.id));
    const removed = held.items.map((item) => item.id).filter((id) => !now.has(id));
    if (changed.length === 0 && removed.length === 0) {
      return null;
    }
    const sent = new Set(changed.map((item) => item.id));
    const items = view.items.map((item) => (sent.has(item.id) ? item : (before.get(item.id) ?? item)));
    const shared = [...sent, ...removed].some((id) => named.has(id));
    const changedAt = shared ? view.changedAt : this.now();
    const part: ReadinessPart = {
      items: { changed, removed, order: view.items.map((item) => item.id) },
      changedAt,
    };
    return { part, state: { items, changedAt } satisfies ReadinessView };
  }
}
