'use client';

import type { ReactElement, ReactNode } from 'react';
import { createElement, useEffect, useState } from 'react';
import { getRunLogPage } from '../../lib/endpoints/endpoints';
import { liveSocket } from '../../lib/live';
import type { LiveBacklog } from '@contract/backlog/chat';
import type { ListPart, LiveFlow, LiveLog, LiveStats, ViewPart } from '@contract/views/live';
import { applyFlowPart, applyViewPart } from '@contract/views/live-parts';
import type { DoneLatelyItem } from '@contract/views/overview/done';
import type { OverviewRange, OverviewView } from '@contract/views/overview/period';
import type { RunsQuery } from '@contract/views/run-list';
import type { ServerState } from '@contract/states/server-pause';
import { LiveContext, type LiveSnapshot, type LiveStore } from './live/bridge-hooks';
import { onBacklog } from './live/backlog-live';
import { HeldWatches, runsQueryKey, WATCH_MESSAGES } from './live/held-watches';
import { LogFollower } from './live/log-follower';
import { ACTIVE_VIEW, RunRowsLive, type RunsParts } from './live/run-rows-live';
import { onDone, onOverview, onStats } from './live/views-live';

export {
  useActiveList,
  useActiveRuns,
  useBacklogEvents,
  useBacklogLastMessage,
  useLiveActions,
  useLiveBridge,
  useLiveMessage,
  useLiveWatch,
} from './live/bridge-hooks';

/** The socket as the watched reads use it: by message name, the typed events of each being those of the contract. */
interface LooseSocket {
  emit(event: string, query: unknown): void;
  on(event: string, listener: (message: unknown) => void): void;
  off(event: string, listener: (message: unknown) => void): void;
}

function loose(socket: ReturnType<typeof liveSocket>): LooseSocket {
  return socket as unknown as LooseSocket;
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
    lastMessageAt: {},
    flow: null,
    logs: [],
    done: null,
    overview: null,
    stats: null,
    statsFailed: null,
    paused: false,
  };
  let watched: string | null = null;
  let overviewQuery: { range: OverviewRange; tz: number } | null = null;
  let statsQuery: { days: number; tz: number } | null = null;
  const watches = new HeldWatches();
  const rows = new RunRowsLive((query) => watches.holds('runs', query));
  // The left list always watches the plain active view, whatever page is open.
  watches.hold('runs', ACTIVE_VIEW);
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
    dropRun: (key) => update(rows.drop(snapshot, key)),
    showList(part, q, filters = {}, cursor) {
      const view: RunsQuery = { part, q, ...(cursor === undefined ? {} : { cursor }), ...filters };
      if (runsQueryKey(view) === runsQueryKey(snapshot.view)) {
        return;
      }
      update(rows.show(view));
    },
    readMark: (query) => rows.stamp(query),
    setPage(page, query, mark) {
      update(rows.onPage(snapshot, page, query, mark));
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
      update({ flow: null, logs: [] });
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
    watch(name, query) {
      // Pages that watch the same read share one watch.
      if (watches.hold(name, query)) {
        loose(liveSocket()).emit(name, watches.message(name));
      }
    },
    unwatch(name, query) {
      // The watch stops when the last page that holds the query lets go; `runs` and `step` send the queries that are left.
      if (watches.release(name, query)) {
        if (name === 'runs') {
          rows.forget(query as RunsQuery);
        }
        loose(liveSocket()).emit(name, watches.message(name));
      }
    },
    listen: (name, listener) => watches.listen(name, listener),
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
        for (const [name, message] of watches.held()) {
          loose(socket).emit(name, message);
        }
      };
      const onDisconnect = (): void => update({ connected: false });
      const onRuns = (entry: { query: RunsQuery } & RunsParts): void =>
        update(rows.onParts(snapshot, entry.query, entry));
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
      const onBacklogEvent = (entry: LiveBacklog): void => {
        update(onBacklog(snapshot, entry));
        backlogListeners.forEach((listener) => listener(entry));
      };
      const onDoneLately = (part: ListPart<DoneLatelyItem>): void => update(onDone(snapshot, part));
      const onOverviewPart = (entry: { range: OverviewRange; part: ViewPart<OverviewView> }): void =>
        update(onOverview(snapshot, entry));
      const onStatsPart = (entry: LiveStats): void => update(onStats(snapshot, entry));
      const onServer = (entry: { part: ViewPart<ServerState> }): void => {
        const state = applyViewPart<ServerState>({ paused: snapshot.paused }, entry.part);
        update({ paused: state?.paused ?? snapshot.paused });
      };
      socket.on('connect', onConnect);
      socket.on('disconnect', onDisconnect);
      socket.on('runs', onRuns);
      socket.on('flow', onFlow);
      socket.on('log', onLog);
      socket.on('backlog', onBacklogEvent);
      socket.on('done', onDoneLately);
      socket.on('overview', onOverviewPart);
      socket.on('stats', onStatsPart);
      socket.on('server', onServer);
      const watchOffs = WATCH_MESSAGES.map((name) => {
        const onWatched = (message: unknown): void => watches.dispatch(name, message);
        loose(socket).on(name, onWatched);
        return () => loose(socket).off(name, onWatched);
      });
      if (socket.connected) {
        update({ connected: true, connects: snapshot.connects + 1 });
        loose(socket).emit('runs', watches.message('runs'));
      }
      return () => {
        socket.off('connect', onConnect);
        socket.off('disconnect', onDisconnect);
        socket.off('runs', onRuns);
        socket.off('flow', onFlow);
        socket.off('log', onLog);
        socket.off('backlog', onBacklogEvent);
        socket.off('done', onDoneLately);
        socket.off('overview', onOverviewPart);
        socket.off('stats', onStatsPart);
        socket.off('server', onServer);
        watchOffs.forEach((off) => off());
      };
    },
  };
}

export function LiveBridgeProvider({ children }: { children: ReactNode }): ReactElement {
  const [store] = useState(createStore);
  useEffect(() => store.attach(), [store]);
  return createElement(LiveContext.Provider, { value: store }, children);
}
