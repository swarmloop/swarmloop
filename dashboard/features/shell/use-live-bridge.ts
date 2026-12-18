'use client';

import type { ReactElement, ReactNode } from 'react';
import { createContext, createElement, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { getRunLogPage } from '../../lib/endpoints/endpoints';
import { liveSocket } from '../../lib/live';
import type { FlowView, RunSummary, StatsView } from '@contract/api';
import type { LiveBacklog } from '@contract/backlog/chat';
import type {
  ListPart,
  LiveCommand,
  LiveEvents,
  LiveFlow,
  LiveLog,
  LiveRunUsage,
  LiveStats,
  ViewPart,
} from '@contract/views/live';
import { applyFlowPart, type ShownLog } from '@contract/views/live-parts';
import type { DoneLatelyItem } from '@contract/views/overview/done';
import type { OverviewRange, OverviewView } from '@contract/views/overview/period';
import type { Part, PartCounts, RunChange, RunsPage, RunsQuery } from '@contract/views/run-list';
import type { ServerState } from '@contract/states/server-pause';
import { applyUsage } from './live/apply-usage';
import { onBacklog } from './live/backlog-live';
import { LogFollower } from './live/log-follower';
import { RunRowsLive, sameQuery } from './live/run-rows-live';
import { onDone, onOverview, onStats } from './live/views-live';

interface LiveSnapshot {
  runs: RunSummary[];
  /** The rows of the active part with no text, no filter and no cursor, kept from the `runs` page and the `run` changes whatever view the list shows. */
  activeRuns: RunSummary[];
  /** The counts of the parts for the active list, unfiltered, kept from the `runs` page and the `run` changes. */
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
  /** Moves when a run's status changes or a run goes, whether or not the list holds the run. */
  statusStamp: number;
  /** Moves on every live run change, so a filtered or paged view can read its page again from the server. */
  listStamp: number;
  /** Per backlog, when its newest planner or person message was written, from the `backlog` events that carried one. */
  lastMessageAt: Record<string, string>;
  /** The flow of the watched run. */
  flow: FlowView | null;
  /** The latest log per step, and per command for the checks step, of the watched run; the newest entry is last. */
  logs: ShownLog[];
  /** The last events message of the watched run. */
  events: LiveEvents | null;
  /** The latest usage entry per run key; a new object on each entry. */
  usage: Record<string, LiveRunUsage>;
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
  /** Moves each time a command of no run ends. */
  commandEnds: number;
}

interface LiveStore {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => LiveSnapshot;
  /** Hears each `backlog` event, one after another in the order they arrive, none lost between renders. */
  subscribeBacklog: (listener: (entry: LiveBacklog) => void) => () => void;
  setRuns: (next: RunSummary[] | ((current: RunSummary[]) => RunSummary[])) => void;
  /** Sets the query the list shows; a changed part, text, filter or cursor clears the rows until its page arrives. */
  showList: (
    part: Part,
    q: string,
    filters?: Pick<RunsQuery, 'backlog' | 'outcome' | 'ended'>,
    cursor?: string,
  ) => void;
  /** Stores a page of the query it was asked for; an answer for another query is dropped. */
  setPage: (page: RunsPage, query: RunsQuery) => void;
  watchRun: (key: string | null) => void;
  /** Asks the server for the Overview of a range and time zone offset now, and again on every connect. */
  watchOverview: (range: OverviewRange, tz: number) => void;
  /** Tells the server this client shows no Overview any more: it is no longer answered, and nothing is asked on connect. */
  unwatchOverview: () => void;
  /** Asks the server for the Stats of some days and time zone offset now, and again on every connect. */
  watchStats: (days: number, tz: number) => void;
  /** Tells the server this client shows no Stats any more: nothing is asked on connect. */
  unwatchStats: () => void;
  /** Connects the socket events to the store and returns the cleanup. */
  attach: () => () => void;
}

function createStore(): LiveStore {
  let snapshot: LiveSnapshot = {
    runs: [],
    activeRuns: [],
    activeCounts: { active: 0, 'needs-you': 0, working: 0, done: 0, planned: 0, all: 0 },
    activeLoaded: false,
    loaded: false,
    connected: false,
    connects: 0,
    counts: { active: 0, 'needs-you': 0, working: 0, done: 0, planned: 0, all: 0 },
    view: { part: 'active', q: '' },
    next: null,
    previous: null,
    otherMatches: 0,
    listing: false,
    statusStamp: 0,
    listStamp: 0,
    lastMessageAt: {},
    flow: null,
    logs: [],
    events: null,
    usage: {},
    done: null,
    overview: null,
    stats: null,
    statsFailed: null,
    paused: false,
    commandEnds: 0,
  };
  let watched: string | null = null;
  let overviewQuery: { range: OverviewRange; tz: number } | null = null;
  let statsQuery: { days: number; tz: number } | null = null;
  const rows = new RunRowsLive();
  const listeners = new Set<() => void>();
  const backlogListeners = new Set<(entry: LiveBacklog) => void>();
  const update = (patch: Partial<LiveSnapshot>): void => {
    snapshot = { ...snapshot, ...patch };
    listeners.forEach((listener) => listener());
  };
  const follower = new LogFollower(
    (logs) => update({ logs }),
    (key, step, command, size) => getRunLogPage(key, step, undefined, { size, command }),
  );
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    subscribeBacklog(listener) {
      backlogListeners.add(listener);
      return () => {
        backlogListeners.delete(listener);
      };
    },
    setRuns: (next) => update({ runs: typeof next === 'function' ? next(snapshot.runs) : next, loaded: true }),
    showList(part, q, filters = {}, cursor) {
      const view: RunsQuery = { part, q, ...(cursor === undefined ? {} : { cursor }), ...filters };
      if (sameQuery(view, snapshot.view)) {
        return;
      }
      update({ view, runs: [], next: null, previous: null, listing: true });
    },
    setPage(page, query) {
      update(rows.onPage(snapshot, page, query));
    },
    watchRun(key) {
      if (key === watched) {
        return;
      }
      watched = key;
      if (key !== null) {
        liveSocket().emit('watch', key);
      }
      follower.reset();
      update({ flow: null, logs: [], events: null });
    },
    watchOverview(range, tz) {
      overviewQuery = { range, tz };
      liveSocket().emit('overview', overviewQuery);
    },
    unwatchOverview() {
      overviewQuery = null;
      liveSocket().emit('overview', null);
    },
    watchStats(days, tz) {
      statsQuery = { days, tz };
      update({ statsFailed: null });
      liveSocket().emit('stats', statsQuery);
    },
    unwatchStats() {
      statsQuery = null;
      liveSocket().emit('stats', null);
    },
    attach() {
      const socket = liveSocket();
      const onConnect = (): void => {
        update({ connected: true, connects: snapshot.connects + 1 });
        if (watched !== null) {
          socket.emit('watch', watched);
        }
        if (overviewQuery !== null) {
          socket.emit('overview', overviewQuery);
        }
        if (statsQuery !== null) {
          socket.emit('stats', statsQuery);
        }
      };
      const onDisconnect = (): void => update({ connected: false });
      const onRuns = (page: RunsPage): void => update(rows.onRuns(snapshot, page));
      const onRun = (change: RunChange): void => update(rows.onRun(snapshot, change));
      const onFlow = (part: LiveFlow): void => {
        if (part.key === watched) {
          update({ flow: applyFlowPart(snapshot.flow, part) });
        }
      };
      const onLog = (entry: LiveLog): void => {
        if (entry.key === watched) {
          follower.take(entry);
        }
      };
      const onEvents = (entry: LiveEvents): void => {
        if (entry.key === watched) {
          update({ events: entry });
        }
      };
      const onUsage = (entry: LiveRunUsage): void =>
        update({ runs: applyUsage(snapshot.runs, entry), usage: { ...snapshot.usage, [entry.key]: entry } });
      const onBacklogEvent = (entry: LiveBacklog): void => {
        update(onBacklog(snapshot, entry));
        backlogListeners.forEach((listener) => listener(entry));
      };
      const onDoneLately = (part: ListPart<DoneLatelyItem>): void => update(onDone(snapshot, part));
      const onOverviewPart = (entry: { range: OverviewRange; part: ViewPart<OverviewView> }): void =>
        update(onOverview(snapshot, entry));
      const onStatsPart = (entry: LiveStats): void => update(onStats(snapshot, entry));
      const onServer = (state: ServerState): void => update({ paused: state.paused });
      const onCommand = (_entry: LiveCommand): void => update({ commandEnds: snapshot.commandEnds + 1 });
      socket.on('connect', onConnect);
      socket.on('disconnect', onDisconnect);
      socket.on('runs', onRuns);
      socket.on('run', onRun);
      socket.on('flow', onFlow);
      socket.on('log', onLog);
      socket.on('events', onEvents);
      socket.on('backlog', onBacklogEvent);
      socket.on('usage', onUsage);
      socket.on('done', onDoneLately);
      socket.on('overview', onOverviewPart);
      socket.on('stats', onStatsPart);
      socket.on('server', onServer);
      socket.on('command', onCommand);
      if (socket.connected) {
        update({ connected: true, connects: snapshot.connects + 1 });
      }
      return () => {
        socket.off('connect', onConnect);
        socket.off('disconnect', onDisconnect);
        socket.off('runs', onRuns);
        socket.off('run', onRun);
        socket.off('flow', onFlow);
        socket.off('log', onLog);
        socket.off('events', onEvents);
        socket.off('backlog', onBacklogEvent);
        socket.off('usage', onUsage);
        socket.off('done', onDoneLately);
        socket.off('overview', onOverviewPart);
        socket.off('stats', onStatsPart);
        socket.off('server', onServer);
        socket.off('command', onCommand);
      };
    },
  };
}

const LiveContext = createContext<LiveStore | null>(null);

export function LiveBridgeProvider({ children }: { children: ReactNode }): ReactElement {
  const [store] = useState(createStore);
  useEffect(() => store.attach(), [store]);
  return createElement(LiveContext.Provider, { value: store }, children);
}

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

/** A number that moves each time a command of no run ends. */
export function useCommandEnds(): number {
  return useLiveBridge((snapshot) => snapshot.commandEnds);
}

export function useLiveActions(): Pick<
  LiveStore,
  'setRuns' | 'showList' | 'setPage' | 'watchRun' | 'watchOverview' | 'unwatchOverview' | 'watchStats' | 'unwatchStats'
> {
  const { setRuns, showList, setPage, watchRun, watchOverview, unwatchOverview, watchStats, unwatchStats } = useStore();
  return { setRuns, showList, setPage, watchRun, watchOverview, unwatchOverview, watchStats, unwatchStats };
}
