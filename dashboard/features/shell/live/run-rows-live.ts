import type { RunSummary } from '@contract/api';
import type { PartCounts, RunChange, RunsPage, RunsQuery } from '@contract/views/run-list';
import { applyRunChange, keepSubtaskRows } from './apply-run-change';

/** True for a query with the same part, text, cursor and filters. */
export function sameQuery(a: RunsQuery, b: RunsQuery): boolean {
  return (
    JSON.stringify([a.part, a.q, a.cursor, a.backlog, a.outcome, a.ended]) ===
    JSON.stringify([b.part, b.q, b.cursor, b.backlog, b.outcome, b.ended])
  );
}

/** True for the active part with no text, no filter and no cursor: the view the socket's `runs` page and live changes keep whole. */
function isPlainActive(view: RunsQuery): boolean {
  return sameQuery(view, { part: 'active', q: '' });
}

/** True when the view has a backlog, outcome or ended filter: its counts follow the filter, so only its own page sets them. */
function isFiltered(view: RunsQuery): boolean {
  return [view.backlog, view.outcome, view.ended].some((filter) => filter !== undefined);
}

/** True for a view with a text: the server matches the text through an epic's subtask rows, which the list does not hold, so its page is read again on a change. */
function isSearching(view: RunsQuery): boolean {
  return view.q.trim() !== '';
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
  statusStamp: number;
  listStamp: number;
}

/** The run rows' reaction to the socket's `runs` page and `run` changes. */
export class RunRowsLive {
  private readonly statuses = new Map<string, string>();

  /** Notes the status of each row, so a later change tells whether one moved. */
  remember(rows: RunSummary[]): void {
    rows.forEach((run) => this.statuses.set(run.key, run.status));
  }

  /** The patch for the `runs` page: the active page is always the active rows and counts, with the subtask rows already held of its epics; the list takes it only in the plain active view. */
  onRuns(state: RunRowsState, page: RunsPage): Partial<RunRowsState> {
    this.remember(page.runs);
    const active = {
      activeRuns: keepSubtaskRows(state.activeRuns, page.runs),
      activeCounts: page.counts,
      activeLoaded: true,
    };
    if (isPlainActive(state.view)) {
      return { ...active, counts: page.counts, runs: keepSubtaskRows(state.runs, page.runs), loaded: true };
    }
    return isFiltered(state.view) ? active : { ...active, counts: page.counts };
  }

  /** The patch for a page: the plain active view always fills the active list; the held query takes a page asked for it, and an answer for another query is dropped. */
  onPage(state: RunRowsState, page: RunsPage, query: RunsQuery): Partial<RunRowsState> {
    const held = sameQuery(query, state.view);
    if (!held && !isPlainActive(query)) {
      return {};
    }
    this.remember(page.runs);
    const active = isPlainActive(query)
      ? { activeRuns: keepSubtaskRows(state.activeRuns, page.runs), activeCounts: page.counts, activeLoaded: true }
      : {};
    if (!held) {
      return active;
    }
    return {
      ...active,
      runs: page.runs,
      counts: page.counts,
      next: page.next,
      previous: page.previous,
      otherMatches: page.otherMatches,
      loaded: true,
      listing: false,
    };
  }

  /** The patch for a `run` change: the stamps, the counts and the rows of the shown view and of the active view. */
  onRun(state: RunRowsState, change: RunChange): Partial<RunRowsState> {
    const moved =
      change.removed.some((key) => this.statuses.delete(key)) ||
      change.rows.some((run) => this.statuses.get(run.key) !== run.status);
    this.remember(change.rows);
    return {
      statusStamp: state.statusStamp + (moved ? 1 : 0),
      listStamp: state.listStamp + 1,
      ...(isFiltered(state.view) ? {} : { counts: change.counts }),
      runs: isSearching(state.view)
        ? state.runs
        : applyRunChange({ runs: state.runs, ...state.view, next: state.next }, change),
      activeRuns: applyRunChange({ runs: state.activeRuns, part: 'active', q: '', next: null }, change),
      activeCounts: change.counts,
    };
  }
}
