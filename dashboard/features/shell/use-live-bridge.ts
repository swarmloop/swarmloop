'use client';

import type { ReactElement, ReactNode } from 'react';
import { createContext, createElement, useContext, useEffect, useState, useSyncExternalStore } from 'react';
import { getRunLogPage } from '../../lib/endpoints/endpoints';
import { liveSocket } from '../../lib/live';
import type { FlowView, RunSummary } from '@contract/api';
import type { LiveBacklog } from '@contract/backlog/chat';
import type { LiveCommand, LiveEvents, LiveFlow, LiveLog, LiveRunUsage } from '@contract/views/live';
import { applyFlowPart, type ShownLog } from '@contract/views/live-parts';
import type { DoneLatelyItem } from '@contract/views/overview/done';
import type { OverviewRange, OverviewView } from '@contract/views/overview/period';
import type { Part, PartCounts, RunChange, RunsPage, RunsQuery } from '@contract/views/run-list';
import type { ServerState } from '@contract/states/server-pause';
import { applyRunChange } from './live/apply-run-change';
import { applyUsage } from './live/apply-usage';
import { LogFollower } from './live/log-follower';

/** True for a query with the same part, text, cursor and filters. */
function sameQuery(a: RunsQuery, b: RunsQuery): boolean {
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

interface LiveSnapshot {
  runs: RunSummary[];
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
  /** Per backlog, a number that moves when its conversation or one of its runs changes. */
  backlogStamps: Record<string, number>;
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
  /** The items of Done lately from the last `done` event; null until the first one. */
  done: DoneLatelyItem[] | null;
  /** The Overview from the last `overview` event, for the range and time zone last asked for; null until the first one. */
  overview: OverviewView | null;
  /** True while the server holds new containers for a restart. */
  paused: boolean;
  /** Moves each time a command of no run ends. */
  commandEnds: number;
}

interface LiveStore {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => LiveSnapshot;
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
  /** Connects the socket events to the store and returns the cleanup. */
  attach: () => () => void;
}

/** The stamps with one more for each named backlog. */
function bumped(stamps: Record<string, number>, names: Iterable<string>): Record<string, number> {
  const next = { ...stamps };
  for (const name of new Set(names)) next[name] = (next[name] ?? 0) + 1;
  return next;
}

function createStore(): LiveStore {
  let snapshot: LiveSnapshot = {
    runs: [],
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
    backlogStamps: {},
    lastMessageAt: {},
    flow: null,
    logs: [],
    events: null,
    usage: {},
    done: null,
    overview: null,
    paused: false,
    commandEnds: 0,
  };
  let watched: string | null = null;
  let overviewQuery: { range: OverviewRange; tz: number } | null = null;
  const statuses = new Map<string, string>();
  // What a backlog's page shows of its labelled runs, so a resent row that did not change moves nothing.
  const labelled = new Map<string, { shown: string; backlog: string }>();
  const remember = (rows: RunSummary[]): void => rows.forEach((run) => statuses.set(run.key, run.status));
  const changedBacklogs = (change: RunChange): string[] => {
    const names: string[] = [];
    for (const key of change.removed) {
      const gone = labelled.get(key);
      if (gone) names.push(gone.backlog);
      labelled.delete(key);
    }
    for (const run of change.rows) {
      if (!run.backlog) continue;
      const shown = JSON.stringify([run.status, run.state, run.currentStep, run.backlog]);
      if (labelled.get(run.key)?.shown !== shown) names.push(run.backlog.name);
      labelled.set(run.key, { shown, backlog: run.backlog.name });
    }
    return names;
  };
  const listeners = new Set<() => void>();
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
    setRuns: (next) => update({ runs: typeof next === 'function' ? next(snapshot.runs) : next, loaded: true }),
    showList(part, q, filters = {}, cursor) {
      const view: RunsQuery = { part, q, ...(cursor === undefined ? {} : { cursor }), ...filters };
      if (sameQuery(view, snapshot.view)) {
        return;
      }
      update({ view, runs: [], next: null, previous: null, listing: true });
    },
    setPage(page, query) {
      if (!sameQuery(query, snapshot.view)) {
        return;
      }
      remember(page.runs);
      update({
        runs: page.runs,
        counts: page.counts,
        next: page.next,
        previous: page.previous,
        otherMatches: page.otherMatches,
        loaded: true,
        listing: false,
      });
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
      };
      const onDisconnect = (): void => update({ connected: false });
      const onRuns = (page: RunsPage): void => {
        remember(page.runs);
        if (isPlainActive(snapshot.view)) {
          update({ counts: page.counts, runs: page.runs, loaded: true });
        } else if (!isFiltered(snapshot.view)) {
          update({ counts: page.counts });
        }
      };
      const onRun = (change: RunChange): void => {
        const moved =
          change.removed.some((key) => statuses.delete(key)) ||
          change.rows.some((run) => statuses.get(run.key) !== run.status);
        remember(change.rows);
        update({
          statusStamp: snapshot.statusStamp + (moved ? 1 : 0),
          listStamp: snapshot.listStamp + 1,
          backlogStamps: bumped(snapshot.backlogStamps, changedBacklogs(change)),
          ...(isFiltered(snapshot.view) ? {} : { counts: change.counts }),
          runs: applyRunChange({ runs: snapshot.runs, ...snapshot.view, next: snapshot.next }, change),
        });
      };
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
      const onBacklog = (entry: LiveBacklog): void =>
        update({
          backlogStamps: bumped(snapshot.backlogStamps, [entry.backlog]),
          ...(entry.message
            ? { lastMessageAt: { ...snapshot.lastMessageAt, [entry.backlog]: entry.message.createdAt } }
            : {}),
        });
      const onDone = (items: DoneLatelyItem[]): void => update({ done: items });
      const onOverview = (view: OverviewView): void => update({ overview: view });
      const onServer = (state: ServerState): void => update({ paused: state.paused });
      const onCommand = (_entry: LiveCommand): void => update({ commandEnds: snapshot.commandEnds + 1 });
      socket.on('connect', onConnect);
      socket.on('disconnect', onDisconnect);
      socket.on('runs', onRuns);
      socket.on('run', onRun);
      socket.on('flow', onFlow);
      socket.on('log', onLog);
      socket.on('events', onEvents);
      socket.on('backlog', onBacklog);
      socket.on('usage', onUsage);
      socket.on('done', onDone);
      socket.on('overview', onOverview);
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
        socket.off('backlog', onBacklog);
        socket.off('usage', onUsage);
        socket.off('done', onDone);
        socket.off('overview', onOverview);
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

/** The stamp of one backlog; it moves when the backlog or one of its runs changes. */
export function useBacklogStamp(name: string): number {
  return useLiveBridge((snapshot) => snapshot.backlogStamps[name] ?? 0);
}

/** When the newest message of one backlog arrived live, or null while none has since the page loaded. */
export function useBacklogLastMessage(name: string): string | null {
  return useLiveBridge((snapshot) => snapshot.lastMessageAt[name] ?? null);
}

/** A number that moves each time a command of no run ends. */
export function useCommandEnds(): number {
  return useLiveBridge((snapshot) => snapshot.commandEnds);
}

export function useLiveActions(): Pick<
  LiveStore,
  'setRuns' | 'showList' | 'setPage' | 'watchRun' | 'watchOverview' | 'unwatchOverview'
> {
  const { setRuns, showList, setPage, watchRun, watchOverview, unwatchOverview } = useStore();
  return { setRuns, showList, setPage, watchRun, watchOverview, unwatchOverview };
}
