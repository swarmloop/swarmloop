'use client';

import type { ReactElement, ReactNode } from 'react';
import { createElement, useEffect, useState } from 'react';
import { getRunLogPage } from '../../lib/endpoints/endpoints';
import { liveSocket } from '../../lib/live';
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
import { applyFlowPart } from '@contract/views/live-parts';
import type { DoneLatelyItem } from '@contract/views/overview/done';
import type { OverviewRange, OverviewView } from '@contract/views/overview/period';
import type { RunChange, RunsPage, RunsQuery } from '@contract/views/run-list';
import type { ServerState } from '@contract/states/server-pause';
import { LiveContext, type LiveSnapshot, type LiveStore } from './live/bridge-hooks';
import { applyUsage } from './live/apply-usage';
import { onBacklog } from './live/backlog-live';
import { HeldWatches, WATCH_MESSAGES } from './live/held-watches';
import { LogFollower } from './live/log-follower';
import { RunRowsLive, sameQuery } from './live/run-rows-live';
import { onDone, onOverview, onStats } from './live/views-live';

export {
  useActiveList,
  useActiveRuns,
  useBacklogEvents,
  useBacklogLastMessage,
  useCommandEnds,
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
  const watches = new HeldWatches();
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
    watch(name, query) {
      if (query === null && !watches.has(name)) {
        return;
      }
      if (query === null) {
        watches.release(name);
      } else {
        watches.hold(name, query);
      }
      // `runs` is stopped with an empty list, every other read with null.
      loose(liveSocket()).emit(name, query ?? (name === 'runs' ? [] : null));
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
        for (const [name, query] of watches.held()) {
          loose(socket).emit(name, query);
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
      const watchOffs = WATCH_MESSAGES.map((name) => {
        const onWatched = (message: unknown): void => watches.dispatch(name, message);
        loose(socket).on(name, onWatched);
        return () => loose(socket).off(name, onWatched);
      });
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
