'use client';

import type { Dispatch, RefObject, SetStateAction } from 'react';
import { useEffect, useRef, useState } from 'react';
import { getRunLog, getStep } from '../../lib/endpoints/endpoints';
import { useLiveBridge } from '../shell';
import { liveLogStep } from './status/phases';
import { fileView, withFileUsage, withLog, withSamples } from './status/step-view';
import type { LiveLog, LiveUsage } from '@contract/views/live';
import type { StepView } from '@contract/api';

export function useStep(
  runKey: string,
  step: string,
  live: boolean,
  revision: string,
  attempts: number,
): {
  view: StepView | null;
  attempt: number;
  setAttempt: Dispatch<SetStateAction<number>>;
  error: string | null;
  /** The step is being fetched: there is neither a view nor an error yet. */
  loading: boolean;
  /** Fetch the step again after an error. */
  retry: () => void;
  follow: RefObject<boolean>;
} {
  const [view, setView] = useState<StepView | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const follow = useRef(true);
  const logs = useLiveBridge((snapshot) => snapshot.logs);
  // The load effect reads the current logs without refetching each time one arrives.
  const currentLogs = useRef(logs);
  const seenLogs = useRef(new WeakSet<LiveLog>());
  const latestLog = useRef<{
    body: string;
    samples: StepView['visits'][number]['samples'];
    usage?: LiveUsage;
  } | null>(null);

  useEffect(() => {
    currentLogs.current = logs;
  });

  useEffect(() => {
    follow.current = true;
    setView(null);
    setAttempt(0);
    setError(null);
  }, [runKey, step]);

  useEffect(() => {
    let stopped = false;
    latestLog.current = null;
    currentLogs.current.forEach((entry) => seenLogs.current.add(entry));
    if (live) {
      follow.current = true;
    }
    getStep(runKey, step)
      .then((body) => {
        if (stopped) {
          return;
        }
        const last = body.visits.at(-1);
        const running = last?.status === 'running';
        const liveLog = latestLog.current;
        const fetched = running ? withFileUsage(body) : body;
        setView(liveLog ? withLog(fetched, liveLog.body, liveLog.samples, liveLog.usage) : fetched);
        setAttempt((current) => (follow.current ? Math.max(body.visits.length - 1, 0) : current));
        setError(null);
      })
      .catch(async (cause: unknown) => {
        if (stopped) {
          return;
        }
        if (step.startsWith('code-review-')) {
          try {
            const raw = await getRunLog(runKey, step);
            if (raw !== null) {
              const fetched = withFileUsage(fileView(step, raw));
              setView(fetched);
              setAttempt(0);
              setError(null);
              return;
            }
          } catch {
            // the server will serve this step after it is rebuilt
          }
        }
        setError(cause instanceof Error ? cause.message : 'step failed');
      });
    return () => {
      stopped = true;
    };
  }, [runKey, step, live, revision, attempts, reload]);

  useEffect(() => {
    const fresh = logs.filter((entry) => !seenLogs.current.has(entry));
    fresh.forEach((entry) => seenLogs.current.add(entry));
    const own = fresh.filter((item) => item.key === runKey && liveLogStep(item.step, step));
    // The output of a check command belongs to its row; only its samples belong to the step.
    const sampled = own.filter((item) => item.command !== undefined).at(-1);
    if (sampled) {
      setView((current) => (current ? withSamples(current, sampled.samples ?? []) : current));
    }
    const entry = own.filter((item) => item.command === undefined).at(-1);
    if (!entry) {
      return;
    }
    const samples = entry.samples ?? [];
    latestLog.current = { body: entry.body, samples, usage: entry.usage };
    setView((current) => (current ? withLog(current, entry.body, samples, entry.usage) : current));
  }, [logs, runKey, step]);

  useEffect(() => {
    if (!live) {
      return;
    }
    follow.current = true;
    if (!view) {
      return;
    }
    const last = Math.max(view.visits.length - 1, 0);
    setAttempt((current) => (current === last ? current : last));
  }, [live]);

  useEffect(() => {
    if (!follow.current || !view) {
      return;
    }
    const last = Math.max(view.visits.length - 1, 0);
    setAttempt((current) => (current === last ? current : last));
  }, [view]);

  const retry = (): void => {
    setError(null);
    setReload((count) => count + 1);
  };

  return { view, attempt, setAttempt, error, loading: view === null && error === null, retry, follow };
}
