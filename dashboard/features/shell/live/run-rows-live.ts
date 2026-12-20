import type { RunSummary } from '@contract/api';
import type { ListPart, ViewPart } from '@contract/views/live';
import { applyListPart, applyViewPart } from '@contract/views/live-parts';
import type { PartCounts, RunsPage, RunsQuery } from '@contract/views/run-list';
import { runsQueryKey } from './held-watches';

/** The left list's own view: the active part with no text, no filter and no cursor, so every active run of every backlog. */
export const ACTIVE_VIEW: RunsQuery = { part: 'active', q: '' };

/** The rest of a run list answer: everything but its rows. */
type PageRest = Omit<RunsPage, 'runs'>;

/** The parts of one watched view that a `runs` message carries. */
export interface RunsParts {
  rows?: ListPart<RunSummary>;
  page?: ViewPart<PageRest>;
}

/** What the run rows of the store hold. */
interface RunRowsState {
  runs: RunSummary[];
  /** The rows of the plain active view, kept whatever view the list shows. */
  activeRuns: RunSummary[];
  /** The counts of the parts as the active list shows them, whatever filter the held view has. */
  activeCounts: PartCounts;
  /** True once the active rows have come from the socket or an API page of the plain active view. */
  activeLoaded: boolean;
  loaded: boolean;
  counts: PartCounts;
  view: RunsQuery;
  next: string | null;
  previous: string | null;
  otherMatches: number;
  listing: boolean;
}

/** What is held of one watched view: the rows and the rest of its page, and how many socket messages were applied to it. */
interface Held {
  runs: RunSummary[] | null;
  rest: PageRest | null;
  applied: number;
}

const rowKey = (row: RunSummary): string => row.key;

/** The view of an epic's subtask rows. */
function parentView(key: string): RunsQuery {
  return { part: 'all', q: '', parent: key };
}

/**
 * The run rows of the store: what each watched view holds, from its page read and the parts of the socket's `runs`
 * messages. The left list's active rows and counts come only from the plain active view; the shown view comes from its
 * own; the subtask rows of an epic come from its parent view and join the rows of the epics both lists hold.
 */
export class RunRowsLive {
  private readonly views = new Map<string, Held>();

  /** `held` says whether a view is still watched: a message or a read for one that is not is dropped. */
  constructor(private readonly held: (query: RunsQuery) => boolean) {}

  /** How many socket messages the view has applied: a read is dropped when this moved since it started. */
  stamp(query: RunsQuery): number {
    return this.views.get(runsQueryKey(query))?.applied ?? 0;
  }

  /** The patch for the parts of a `runs` message: its rows by key and its page as a view part. */
  onParts(state: RunRowsState, query: RunsQuery, parts: RunsParts): Partial<RunRowsState> {
    const view = this.viewOf(query);
    if (!view) {
      return {};
    }
    view.applied += 1;
    if (parts.rows) {
      view.runs = applyListPart(view.runs, parts.rows, rowKey) ?? view.runs;
    }
    if (parts.page) {
      view.rest = applyViewPart(view.rest, parts.page) ?? view.rest;
    }
    return this.patch(state.view);
  }

  /** The patch for a page read: the whole page of its view, unless a socket message reached the view since the read started (`since`). */
  onPage(state: RunRowsState, page: RunsPage, query: RunsQuery, since: number): Partial<RunRowsState> {
    const view = this.viewOf(query);
    if (!view || view.applied !== since) {
      return {};
    }
    const { runs, ...rest } = page;
    view.runs = runs;
    view.rest = rest;
    return this.patch(state.view);
  }

  /** The patch for the view the list shows: its rows and page when held, else an empty list until its page arrives. */
  show(view: RunsQuery): Partial<RunRowsState> {
    const own = this.patch(view);
    return 'loaded' in own ? { view, ...own } : { view, runs: [], next: null, previous: null, listing: true };
  }

  /** Forgets a view that is no longer watched, so its rows are never taken for current. */
  forget(query: RunsQuery): void {
    this.views.delete(runsQueryKey(query));
  }

  /** The patch for a run that was removed: it leaves every view. */
  drop(state: RunRowsState, key: string): Partial<RunRowsState> {
    for (const view of this.views.values()) {
      view.runs = view.runs?.filter((run) => run.key !== key) ?? null;
    }
    return this.patch(state.view);
  }

  /** The held view of a watched query, made when it is first heard; none for a query that is not watched. */
  private viewOf(query: RunsQuery): Held | undefined {
    if (!this.held(query)) {
      return undefined;
    }
    const key = runsQueryKey(query);
    const view = this.views.get(key) ?? { runs: null, rest: null, applied: 0 };
    this.views.set(key, view);
    return view;
  }

  /** The active list and the shown view as the held views give them; a view that is not whole yet gives nothing. */
  private patch(shown: RunsQuery): Partial<RunRowsState> {
    const active = this.whole(ACTIVE_VIEW);
    const own = this.whole(shown);
    return {
      ...(active && { activeRuns: active.runs, activeCounts: active.rest.counts, activeLoaded: true }),
      ...(own && {
        runs: own.runs,
        counts: own.rest.counts,
        next: own.rest.next,
        previous: own.rest.previous,
        otherMatches: own.rest.otherMatches,
        loaded: true,
        listing: false,
      }),
    };
  }

  /** The rows of a view with the subtask rows of its epics, and the rest of its page; none until both have come. */
  private whole(query: RunsQuery): { runs: RunSummary[]; rest: PageRest } | undefined {
    const view = this.views.get(runsQueryKey(query));
    if (!view?.runs || !view.rest) {
      return undefined;
    }
    const subtasks = view.runs.flatMap((run) => this.views.get(runsQueryKey(parentView(run.key)))?.runs ?? []);
    return { runs: [...view.runs, ...subtasks], rest: view.rest };
  }
}
