'use client';

import { createContext, useContext, useEffect, useRef, useSyncExternalStore } from 'react';
import type { FlowView, RunSummary, StatsView } from '@contract/api';
import type { LiveBacklog } from '@contract/backlog/chat';
import type { ShownLog } from '@contract/views/live-parts';
import type { DoneLatelyItem } from '@contract/views/overview/done';
import type { OverviewRange, OverviewView } from '@contract/views/overview/period';
import type { WatchMessage, WatchMessageName, WatchName, WatchQuery } from './held-watches';
import type { Part, PartCounts, RunsPage, RunsQuery } from '@contract/views/run-list';

export interface LiveSnapshot {
  runs: RunSummary[];
  /** The rows of the active part with no text, no filter and no cursor, kept from the parts of its watched view whatever view the list shows. */
  activeRuns: RunSummary[];
  /** The counts of the parts for the active list, unfiltered, kept from the parts of its watched view. */
  activeCounts: PartCounts;
  /** True once the active list has come from the socket or an API page of the plain active view. */
  activeLoaded: boolean;
  /** True once the runs list has come from the API or the socket. */
  loaded: boolean;
  connected: boolean;
  /** How many times the socket has connected; it moves on every connect, even one that follows a disconnect in the same render batch. */
  connects: number;
  /** The counts of the parts, from the server. */
  counts: PartCounts;
  /** The query the list shows: part, text, cursor and filters. */
  view: RunsQuery;
  /** The cursor of the next (older) page of the view, or null on the last page. */
  next: string | null;
  /** The cursor of the previous (newer) page of the view, or null on the first page. */
  previous: string | null;
  /** The runs of the other part that match the filter text. */
  otherMatches: number;
  /** True while the list of a newly chosen part has not arrived. */
  listing: boolean;
  /** Per backlog, when its newest planner or person message was written, from the `backlog` events that carried one. */
  lastMessageAt: Record<string, string>;
  /** The flow of the watched run. */
  flow: FlowView | null;
  /** The latest log per step, and per command for the checks step, of the watched run; the newest entry is last. */
  logs: ShownLog[];
  /** The items of Done lately, from the `done` events applied one after another; null until the first one. */
  done: DoneLatelyItem[] | null;
  /** The Overview, from the `overview` events applied one after another, for the range and time zone last asked for; null until the first one. */
  overview: OverviewView | null;
  /** The Stats report from the last `stats` event, for the days and time zone last asked for; null until the first one. */
  stats: StatsView | null;
  /** Why the server could not work the Stats report out, from the last `stats` event; null while it can. */
  statsFailed: string | null;
  /** True while the server holds new containers for a restart. */
  paused: boolean;
}

export interface LiveStore {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => LiveSnapshot;
  /** Hears each `backlog` event, one after another in the order they arrive, none lost between renders. */
  subscribeBacklog: (listener: (entry: LiveBacklog) => void) => () => void;
  /** Takes a run that was removed out of every held view. */
  dropRun: (key: string) => void;
  /** Sets the query the list shows; a changed part, text, filter or cursor clears the rows until its page arrives. */
  showList: (
    part: Part,
    q: string,
    filters?: Pick<RunsQuery, 'backlog' | 'outcome' | 'ended'>,
    cursor?: string,
  ) => void;
  /** How many socket messages the watched view of a query has applied: the mark a read of that query carries. */
  readMark: (query: RunsQuery) => number;
  /** Stores a page read of a watched query; the page is dropped when the query is not watched or a socket message reached it since `mark`. */
  setPage: (page: RunsPage, query: RunsQuery, mark: number) => void;
  watchRun: (key: string | null) => void;
  /** Asks the server for the Overview of a range and time zone offset now, and again on every connect. */
  watchOverview: (range: OverviewRange, tz: number) => void;
  /** Tells the server this client shows no Overview any more: it is no longer answered, and nothing is asked on connect. */
  unwatchOverview: () => void;
  /** Asks the server for the Stats of some days and time zone offset now, and again on every connect. */
  watchStats: (days: number, tz: number) => void;
  /** Tells the server this client shows no Stats any more: nothing is asked on connect. */
  unwatchStats: () => void;
  /** Asks the server for the parts of a read now, and again on every connect; `runs` and `step` send every query held. */
  watch: <N extends WatchName>(name: N, query: WatchQuery<N>) => void;
  /** Lets one holder of a watch go; the server is told to stop when no page holds the query any more. */
  unwatch: <N extends WatchName>(name: N, query: WatchQuery<N>) => void;
  /** Hears each message of a watched read, one after another in the order they arrive. */
  listen: <N extends WatchMessageName>(name: N, listener: (message: WatchMessage<N>) => void) => () => void;
  /** Connects the socket events to the store and returns the cleanup. */
  attach: () => () => void;
}

export const LiveContext = createContext<LiveStore | null>(null);

function useStore(): LiveStore {
  const store = useContext(LiveContext);
  if (!store) {
    throw new Error('useLiveBridge needs a LiveBridgeProvider');
  }
  return store;
}

/** Reads one part of the snapshot; the component re-renders only when that part changes. */
export function useLiveBridge<T>(select: (snapshot: LiveSnapshot) => T): T {
  const store = useStore();
  return useSyncExternalStore(
    store.subscribe,
    () => select(store.getSnapshot()),
    () => select(store.getSnapshot()),
  );
}

/**
 * Hears every `backlog` event in the order it arrives, whatever the renders in between; the listener may change between
 * renders. A part that shows a backlog item and is rendered outside the bridge, as a component test does, hears none.
 */
export function useBacklogEvents(listener: (entry: LiveBacklog) => void): void {
  const store = useContext(LiveContext);
  const latest = useRef(listener);
  useEffect(() => {
    latest.current = listener;
  });
  useEffect(() => store?.subscribeBacklog((entry) => latest.current(entry)), [store]);
}

/** When the newest message of one backlog arrived live, or null while none has since the page loaded. */
export function useBacklogLastMessage(name: string): string | null {
  return useLiveBridge((snapshot) => snapshot.lastMessageAt[name] ?? null);
}

/** The rows of the active part, kept live whatever view the run list shows. */
export function useActiveRuns(): RunSummary[] {
  return useLiveBridge((snapshot) => snapshot.activeRuns);
}

/** The active runs with their counts, kept live whatever view the run list shows; `loaded` is false until the first of them arrives. */
export function useActiveList(): { runs: RunSummary[]; counts: PartCounts; loaded: boolean } {
  const runs = useLiveBridge((snapshot) => snapshot.activeRuns);
  const counts = useLiveBridge((snapshot) => snapshot.activeCounts);
  const loaded = useLiveBridge((snapshot) => snapshot.activeLoaded);
  return { runs, counts, loaded };
}

/**
 * Watches the parts of a read while `query` is not null: the bridge sends it when it changes and again on every connect,
 * and tells the server to stop when the query goes null and when the component goes.
 */
export function useLiveWatch<N extends WatchName>(name: N, query: WatchQuery<N> | null): void {
  const store = useStore();
  const held = JSON.stringify(query);
  useEffect(() => {
    if (query === null) {
      return;
    }
    store.watch(name, query);
    // The watch of a page lasts while its query does; pages with the same query share one watch.
    return () => store.unwatch(name, query);
    // The query is held by its text, so an equal query of a new render sends nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, name, held]);
}

/** Hears each message of a watched read; the listener may change between renders. */
export function useLiveMessage<N extends WatchMessageName>(
  name: N,
  listener: (message: WatchMessage<N>) => void,
): void {
  const store = useStore();
  const latest = useRef(listener);
  useEffect(() => {
    latest.current = listener;
  });
  useEffect(() => store.listen(name, (message) => latest.current(message)), [store, name]);
}

export function useLiveActions(): Pick<
  LiveStore,
  | 'dropRun'
  | 'showList'
  | 'readMark'
  | 'setPage'
  | 'watchRun'
  | 'watchOverview'
  | 'unwatchOverview'
  | 'watchStats'
  | 'unwatchStats'
> {
  const { dropRun, showList, readMark, setPage, watchRun, watchOverview, unwatchOverview, watchStats, unwatchStats } =
    useStore();
  return { dropRun, showList, readMark, setPage, watchRun, watchOverview, unwatchOverview, watchStats, unwatchStats };
}
