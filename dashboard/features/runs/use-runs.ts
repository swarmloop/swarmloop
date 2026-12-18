'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { listRuns, removeRun as deleteRun } from '../../lib/endpoints/endpoints';
import { useLiveActions, useLiveBridge } from '../shell';
import type { RunSummary } from '@contract/api';
import type { PartCounts, RunsQuery } from '@contract/views/run-list';

const WORKING_TICK_MS = 1000;
const IDLE_TICK_MS = 30_000;

/** The view of the left list: the active part with no text, no filter and no cursor. */
const ACTIVE_VIEW: RunsQuery = { part: 'active', q: '' };

/** True when the held query has a text, a filter or a cursor: its rows and counts are the server's, not the live list's. */
function isServerPage(view: RunsQuery): boolean {
  return (
    view.q.trim() !== '' || [view.cursor, view.backlog, view.outcome, view.ended].some((word) => word !== undefined)
  );
}

export function useRuns(): {
  runs: RunSummary[];
  counts: PartCounts;
  otherMatches: number;
  /** The cursor of the next (older) page of the shown query, or null on the last page. */
  next: string | null;
  /** The cursor of the previous (newer) page of the shown query, or null on the first page. */
  previous: string | null;
  /** True while the list of a newly chosen part has not arrived. */
  listing: boolean;
  loaded: boolean;
  now: number;
  error: string | null;
  connected: boolean;
  /** Lists the runs again after a failed load. */
  retry: () => void;
  removeRun: (key: string) => Promise<void>;
} {
  const runs = useLiveBridge((snapshot) => snapshot.runs);
  const connected = useLiveBridge((snapshot) => snapshot.connected);
  const connects = useLiveBridge((snapshot) => snapshot.connects);
  const loaded = useLiveBridge((snapshot) => snapshot.loaded);
  const counts = useLiveBridge((snapshot) => snapshot.counts);
  const view = useLiveBridge((snapshot) => snapshot.view);
  const listStamp = useLiveBridge((snapshot) => snapshot.listStamp);
  const next = useLiveBridge((snapshot) => snapshot.next);
  const previous = useLiveBridge((snapshot) => snapshot.previous);
  const otherMatches = useLiveBridge((snapshot) => snapshot.otherMatches);
  const listing = useLiveBridge((snapshot) => snapshot.listing);
  const activeRuns = useLiveBridge((snapshot) => snapshot.activeRuns);
  const { setRuns, setPage } = useLiveActions();
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);

  const fail = useCallback((cause: unknown): void => {
    if (mounted.current) {
      setError(cause instanceof Error ? cause.message : 'api is not reachable');
    }
  }, []);

  // The held view is read, and the left list's own active view with it when another view is held, so the list loads with no socket.
  const reload = useCallback((): void => {
    setError(null);
    const read = (query: RunsQuery): void => {
      listRuns(query)
        .then((page) => {
          if (mounted.current) {
            setPage(page, query);
          }
        })
        .catch(fail);
    };
    read(view);
    if (view.part !== 'active' || isServerPage(view)) {
      read(ACTIVE_VIEW);
    }
  }, [view, setPage, fail]);

  useEffect(() => {
    mounted.current = true;
    reload();
    return () => {
      mounted.current = false;
    };
  }, [reload]);

  // Every connect, the first included, may follow missed changes: the shown part and filter are read again.
  const seenConnects = useRef(connects);
  useEffect(() => {
    if (connects > seenConnects.current) {
      reload();
    }
    seenConnects.current = connects;
  }, [connects, reload]);

  // A live change of a held view with a text, a filter or a cursor reads its page again from the server, one request at a
  // time: a change that comes while one is in flight makes one more request after it.
  const latestView = useRef(view);
  latestView.current = view;
  const reading = useRef<RunsQuery | null>(null);
  const folded = useRef(false);
  const readHeld = useCallback(async (): Promise<void> => {
    if (reading.current === view) {
      folded.current = true;
      return;
    }
    reading.current = view;
    try {
      do {
        folded.current = false;
        const page = await listRuns(view);
        if (mounted.current) {
          setPage(page, view);
        }
      } while (folded.current && latestView.current === view);
    } catch (cause) {
      fail(cause);
    } finally {
      if (reading.current === view) {
        reading.current = null;
      }
    }
  }, [view, setPage, fail]);
  const seenStamp = useRef(listStamp);
  useEffect(() => {
    if (listStamp !== seenStamp.current && isServerPage(view)) {
      void readHeld();
    }
    seenStamp.current = listStamp;
  }, [listStamp, view, readHeld]);

  useEffect(() => {
    setError(null);
  }, [runs]);

  // The time of a working step counts in seconds, in the shown rows and in the left list. With nothing working, the relative times and day headers still move on.
  const running = [...runs, ...activeRuns].some((run) => run.status === 'running');
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), running ? WORKING_TICK_MS : IDLE_TICK_MS);
    return () => clearInterval(timer);
  }, [running]);

  async function removeRun(key: string): Promise<void> {
    await deleteRun(key);
    setRuns((current) => current.filter((run) => run.key !== key));
  }

  return {
    runs,
    counts,
    otherMatches,
    next,
    previous,
    listing,
    loaded,
    now,
    error,
    connected,
    retry: reload,
    removeRun,
  };
}
