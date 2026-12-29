'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { listRuns, removeRun as deleteRun } from '../../lib/endpoints/endpoints';
import { useLiveActions, useLiveBridge, useLiveWatch, useOnReconnect, useTakenCommands } from '../shell';
import type { RunSummary } from '@contract/api';
import { isTaken } from '@contract/commands/command';
import type { PartCounts } from '@contract/views/run-list';

const WORKING_TICK_MS = 1000;
const IDLE_TICK_MS = 30_000;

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
  /** Removes a run: its row and its page go once the removal has ended. */
  removeRun: (key: string, onRemoved: () => void) => Promise<void>;
  /** The notice of a removal the server took and is still at work on; null when none. */
  removeNotice: string | null;
  /** The error of a removal that ended with one; null when none. */
  removeError: string | null;
} {
  const runs = useLiveBridge((snapshot) => snapshot.runs);
  const connected = useLiveBridge((snapshot) => snapshot.connected);
  const loaded = useLiveBridge((snapshot) => snapshot.loaded);
  const counts = useLiveBridge((snapshot) => snapshot.counts);
  const view = useLiveBridge((snapshot) => snapshot.view);
  const next = useLiveBridge((snapshot) => snapshot.next);
  const previous = useLiveBridge((snapshot) => snapshot.previous);
  const otherMatches = useLiveBridge((snapshot) => snapshot.otherMatches);
  const listing = useLiveBridge((snapshot) => snapshot.listing);
  const activeRuns = useLiveBridge((snapshot) => snapshot.activeRuns);
  const { dropRun, readMark, setPage } = useLiveActions();
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string[]>([]);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const removeNotice =
    removing.length === 0
      ? null
      : removing.map((key) => `Removing ${key} is at work; the list keeps it until the removal ends.`).join(' ');
  const { ended } = useTakenCommands();
  const mounted = useRef(true);

  const fail = useCallback((cause: unknown): void => {
    if (mounted.current) {
      setError(cause instanceof Error ? cause.message : 'api is not reachable');
    }
  }, []);

  // The shown view is watched while the list is mounted: its parts keep what a read gave current.
  useLiveWatch('runs', view);

  // The shown view is read when the list opens, when a person's navigation changes it and after a reconnect. The left
  // list needs no read: its own view comes from the socket.
  const reload = useCallback((): void => {
    setError(null);
    const mark = readMark(view);
    listRuns(view)
      .then((page) => {
        if (mounted.current) {
          setPage(page, view, mark);
        }
      })
      .catch(fail);
  }, [view, readMark, setPage, fail]);

  useEffect(() => {
    mounted.current = true;
    reload();
    return () => {
      mounted.current = false;
    };
  }, [reload]);

  // A reconnect may follow missed changes: the shown part and filter are read again. The first connect reads nothing extra.
  useOnReconnect(reload);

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

  async function removeRun(key: string, onRemoved: () => void): Promise<void> {
    setRemoveError(null);
    const answer = await deleteRun(key);
    if (!isTaken(answer)) {
      dropRun(key);
      onRemoved();
      return;
    }
    setRemoving((current) => [...current, key]);
    ended(answer).then(
      () => {
        setRemoving((current) => current.filter((item) => item !== key));
        dropRun(key);
        onRemoved();
      },
      (cause: Error) => {
        setRemoving((current) => current.filter((item) => item !== key));
        setRemoveError(`Removing ${key} failed: ${cause.message}`);
      },
    );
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
    removeNotice,
    removeError,
  };
}
