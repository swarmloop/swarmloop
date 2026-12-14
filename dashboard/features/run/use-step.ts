'use client';

import { useEffect, useRef, useState } from 'react';
import { getStep, getStepEvents } from '../../lib/endpoints/endpoints';
import { type ShownLog, useLiveBridge } from '../shell';
import { liveLogStep } from './status/phases';
import { eventsView, withFileUsage, withLog, withSamples } from './status/step-view';
import type { LiveUsage } from '@contract/views/live';
import type { StepView } from '@contract/api';
import type { StepEvent } from '@contract/steps/step-events';

export function useStep(
  runKey: string,
  step: string,
  live: boolean,
  /** Moves when a visit of the step starts or ends: the step is read again then, not on every revision of the run. */
  visitMark: string,
  attempts: number,
  chosen: number | null,
): {
  view: StepView | null;
  attempt: number;
  error: string | null;
  /** The step is being fetched: there is neither a view nor an error yet. */
  loading: boolean;
  /** Fetch the step again after an error. */
  retry: () => void;
} {
  const [view, setView] = useState<StepView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const logs = useLiveBridge((snapshot) => snapshot.logs);
  // The load effect reads the current logs without refetching each time one arrives.
  const currentLogs = useRef(logs);
  const seenLogs = useRef(new WeakSet<ShownLog>());
  const latestLog = useRef<{
    body: string;
    samples: StepView['visits'][number]['samples'];
    usage?: LiveUsage;
  } | null>(null);

  useEffect(() => {
    currentLogs.current = logs;
  });

  useEffect(() => {
    setView(null);
    setError(null);
  }, [runKey, step]);

  useEffect(() => {
    let stopped = false;
    latestLog.current = null;
    currentLogs.current.forEach((entry) => seenLogs.current.add(entry));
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
        setError(null);
      })
      .catch(async (cause: unknown) => {
        if (stopped) {
          return;
        }
        if (step.startsWith('code-review-')) {
          try {
            const events: StepEvent[] = [];
            let after: number | null = 0;
            while (after !== null) {
              const page = await getStepEvents(runKey, step, after);
              events.push(...page.events);
              after = page.next;
            }
            if (events.length > 0) {
              setView(withFileUsage(eventsView(step, events)));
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
  }, [runKey, step, live, visitMark, attempts, reload]);

  useEffect(() => {
    const fresh = logs.filter((entry) => !seenLogs.current.has(entry));
    fresh.forEach((entry) => seenLogs.current.add(entry));
    const own = fresh.filter((item) => item.key === runKey && liveLogStep(item.step, step));
    // The output of a check command belongs to its row; only its samples belong to the step.
    const sampled = own.filter((item) => item.command !== undefined).flatMap((item) => item.samples);
    if (sampled.length > 0) {
      setView((current) => (current ? withSamples(current, sampled) : current));
    }
    const entry = own.filter((item) => item.command === undefined).at(-1);
    if (!entry) {
      return;
    }
    const samples = entry.samples;
    latestLog.current = { body: entry.body, samples, usage: entry.usage };
    setView((current) => (current ? withLog(current, entry.body, samples, entry.usage) : current));
  }, [logs, runKey, step]);

  const visits = view?.visits ?? [];
  const chosenIndex = chosen === null ? -1 : visits.findLastIndex((visit) => visit.attempt === chosen);
  const attempt = chosenIndex >= 0 ? chosenIndex : Math.max(visits.length - 1, 0);

  const retry = (): void => {
    setError(null);
    setReload((count) => count + 1);
  };

  return { view, attempt, error, loading: view === null && error === null, retry };
}
