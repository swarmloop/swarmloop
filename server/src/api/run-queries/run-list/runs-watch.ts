import type { RunSummary } from '../../../contract/api';
import type { ListPart, ViewPart } from '../../../contract/views/live';
import { listPartOf, viewPartOf } from '../../../contract/views/live-parts';
import type { RunsPage, RunsQuery } from '../../../contract/views/run-list';
import { pageOf as answerPage } from './page';
import type { WatchDefinition, WatchResult } from '../../../live/watch-registry';

/** The rest of a run list answer: everything but its rows. */
type PageRest = Omit<RunsPage, 'runs'>;

/** What a call of the watch keeps: the rows and the rest of the page last sent. */
interface Sent {
  rows: RunSummary[];
  rest: PageRest;
}

/** The message of a watched run list view: the query it answers and the parts of the page that changed. */
interface RunsMessage {
  query: RunsQuery;
  rows?: ListPart<RunSummary>;
  page?: ViewPart<PageRest>;
}

const rowKey = (row: RunSummary): string => row.key;

/**
 * The watched run list view of a query: the whole page first, then only the rows that changed, left or moved and the
 * parts of the rest of the page (counts, other matches, cursors) that differ. A batch with any run change is heeded.
 * `readRows` gives the rows the batch just refreshed; each distinct query is worked out once for a batch, however many
 * sockets watch it.
 */
export function runsWatch(readRows: () => Promise<RunSummary[]>): WatchDefinition {
  /** The pages worked out for the batch being answered, by query; a new batch starts them over. */
  const pages = new Map<string, Promise<RunsPage>>();
  let batch: unknown;
  const pageOf = async (query: unknown): Promise<RunsPage> => answerPage(await readRows(), query as RunsQuery);
  const shared = (query: unknown): Promise<RunsPage> => {
    const key = JSON.stringify(query);
    const held = pages.get(key) ?? pageOf(query);
    pages.set(key, held);
    return held;
  };
  const answer = (page: RunsPage, last: Sent | null): WatchResult | null => {
    const { runs, ...rest } = page;
    const rows = listPartOf(last?.rows ?? null, runs, rowKey);
    const view = viewPartOf(last?.rest ?? null, rest);
    if (!rows && !view) {
      return null;
    }
    return { part: { ...(rows && { rows }), ...(view && { page: view }) }, state: { rows: runs, rest } satisfies Sent };
  };
  return {
    first: async (query) => answer(await pageOf(query), null),
    next: async (query, _login, state) => answer(await shared(query), state as Sent),
    heeds: (changes) => {
      if (changes !== batch) {
        batch = changes;
        pages.clear();
      }
      return changes.length > 0;
    },
    payload: (query, part) => ({ query, ...(part as Omit<RunsMessage, 'query'>) }),
  };
}
