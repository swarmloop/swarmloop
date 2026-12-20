'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { RunBriefView } from '@contract/views/run-brief';
import type { ViewPart } from '@contract/views/live';
import { applyViewPart } from '@contract/views/live-parts';
import { getBrief } from '../../lib/endpoints/endpoints';
import { useLiveMessage, useLiveWatch } from '../shell';

/**
 * The run's brief and plan for the Brief & plan tab. It is read when the tab's body mounts and again on `retry` or `reload`.
 * From then on the socket's `brief` parts keep it current; a part that comes while a read runs is applied to that read's
 * answer, and the whole view a reconnect brings replaces the held one.
 */
export function useBriefView(runKey: string): {
  view: RunBriefView | null;
  loading: boolean;
  error: string | null;
  retry: () => void;
  /** Reads the view again, keeping the one held on screen until the answer comes. */
  reload: () => void;
} {
  const [view, setView] = useState<RunBriefView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reads, setReads] = useState(0);
  /** The parts that came while a read runs, or null while none runs. */
  const waiting = useRef<ViewPart<RunBriefView>[] | null>(null);

  useEffect(() => {
    let stopped = false;
    const queued: ViewPart<RunBriefView>[] = [];
    waiting.current = queued;
    getBrief(runKey)
      .then((body) => {
        if (!stopped) {
          setView(queued.reduce<RunBriefView>((held, part) => applyViewPart(held, part) ?? held, body));
          setError(null);
        }
      })
      .catch((cause: unknown) => {
        if (!stopped) {
          setError(cause instanceof Error ? cause.message : 'The brief could not be read.');
        }
      })
      .finally(() => {
        if (waiting.current === queued) {
          waiting.current = null;
        }
      });
    return () => {
      stopped = true;
      if (waiting.current === queued) {
        waiting.current = null;
      }
    };
  }, [runKey, reads]);

  useLiveWatch('brief', runKey);
  useLiveMessage('brief', (message) => {
    if (message.key !== runKey) {
      return;
    }
    if (waiting.current) {
      waiting.current.push(message.part);
      return;
    }
    setView((current) => applyViewPart(current, message.part) ?? current);
  });

  const reload = useCallback(() => setReads((count) => count + 1), []);
  const retry = useCallback(() => {
    setError(null);
    setReads((count) => count + 1);
  }, []);
  return { view, loading: view === null && error === null, error, retry, reload };
}
