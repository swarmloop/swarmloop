'use client';

import { useEffect, useRef, useState } from 'react';
import { getStep } from '../../lib/endpoints/endpoints';
import { type ShownLog, useLiveBridge, useLiveMessage, useLiveWatch, useOnReconnect } from '../shell';
import { liveLogStep } from './status/phases';
import { withLog, withPush, withSamples } from './status/step-view';
import type { LiveUsage } from '@contract/views/live';
import type { StepView } from '@contract/api';
import type { ViewPart } from '@contract/views/live';
import { applyViewPart } from '@contract/views/live-parts';

/** What a step's live log last said. `body` is the text a note or a shell log shows; '' for an agent attempt's push. */
interface LatestLog {
  body: string;
  samples: StepView['visits'][number]['samples'];
  usage?: LiveUsage;
}

/** The view with what the live log last said: its text while it has some, else only its samples and usage. */
function withLive(view: StepView, latest: LatestLog): StepView {
  return latest.body === ''
    ? withPush(view, latest.samples, latest.usage)
    : withLog(view, latest.body, latest.samples, latest.usage);
}

/**
 * The view of one step of a run. It is read when the step opens (and on `retry`) and after a reconnect. Between those the
 * socket's `step` parts keep it current; a part that comes while a read runs is applied to that read's answer.
 */
export function useStep(
  runKey: string,
  step: string,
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
  const latestLog = useRef<LatestLog | null>(null);
  /** The parts that came while a read runs, or null while none runs. */
  const waiting = useRef<ViewPart<StepView>[] | null>(null);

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
    const queued: ViewPart<StepView>[] = [];
    waiting.current = queued;
    getStep(runKey, step)
      .then((body) => {
        if (stopped) {
          return;
        }
        const read = queued.reduce<StepView>((held, part) => applyViewPart(held, part) ?? held, body);
        const liveLog = latestLog.current;
        setView(liveLog ? withLive(read, liveLog) : read);
        setError(null);
      })
      .catch((cause: unknown) => {
        if (!stopped) {
          setError(cause instanceof Error ? cause.message : 'step failed');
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
  }, [runKey, step, reload]);

  useLiveWatch('step', { key: runKey, step });
  useLiveMessage('step', (message) => {
    if (message.key !== runKey || message.step !== step) {
      return;
    }
    if (waiting.current) {
      waiting.current.push(message.part);
      return;
    }
    setView((current) => {
      const next = current ? applyViewPart(current, message.part) : null;
      if (!next) {
        return current;
      }
      return latestLog.current ? withLive(next, latestLog.current) : next;
    });
  });
  // A reconnect may follow missed parts.
  useOnReconnect(() => setReload((count) => count + 1));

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
    const latest = { body: entry.body, samples, usage: entry.usage };
    latestLog.current = latest;
    setView((current) => (current ? withLive(current, latest) : current));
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
