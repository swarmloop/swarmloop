'use client';

import type { Dispatch, SetStateAction } from 'react';
import { useEffect, useRef, useState } from 'react';
import { getFlow } from '../../lib/endpoints/endpoints';
import { openElapsed, visitStored } from '../../lib/format/elapsed';
import { type ShownLog, useLiveActions, useLiveBridge } from '../shell';
import { runPath, runViewOf, tabOf, tabWords, type RunTab } from '../../lib/view-paths';
import { useViewUrl } from '../../lib/view-url';
import { useRunCommands } from './use-run-commands';
import { followedStep } from './status/followed-step';
import { applyFlow, applyReviewLog, type FlowMemory } from './status/flow-state';
import type { PhaseName } from '@contract/steps/steps';
import type { FlowView } from '@contract/api';

export function useRunFlow(runKey: string): {
  flow: FlowView | null;
  setFlow: Dispatch<SetStateAction<FlowView | null>>;
  error: string | null;
  confirmStop: boolean;
  setConfirmStop: Dispatch<SetStateAction<boolean>>;
  replay: string | null;
  setReplay: Dispatch<SetStateAction<string | null>>;
  pending: { prompt: string; phases: PhaseName[]; attachments?: string[] } | null;
  setPending: Dispatch<SetStateAction<{ prompt: string; phases: PhaseName[]; attachments?: string[] } | null>>;
  selected: string | null;
  now: number;
  openMs: number;
  selectStep: (name: string) => void;
  /** The tab the URL names; null when it names none. */
  tab: RunTab | null;
  /** Open a tab as a new history entry, keeping the chosen step. */
  selectTab: (tab: RunTab) => void;
  /** Fetch the run again, for the Retry of a failed load. */
  reload: () => void;
  applyWaiting: (next: FlowView) => void;
  stopRun: () => Promise<void>;
  rebaseRun: () => Promise<void>;
  startReplay: (step: string, prompt: string, phases: PhaseName[], attachments?: string[]) => Promise<void>;
  resumeRun: () => void;
  skipTask: (taskId: string) => Promise<void>;
  /** The notice of a command taken and still at work; null when none. */
  notice: string | null;
  /** The error of a taken command that ended with one; null when none. */
  commandError: string | null;
} {
  const [flow, setFlow] = useState<FlowView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmStop, setConfirmStop] = useState(false);
  const [replay, setReplay] = useState<string | null>(null);
  const [pending, setPending] = useState<{ prompt: string; phases: PhaseName[]; attachments?: string[] } | null>(null);
  const [loads, setLoads] = useState(0);
  const memory = useRef<FlowMemory>({ pinnedAt: null, heldMs: 0, heldStart: null, openReviews: [] });
  const { pathname, words, go } = useViewUrl();
  const [now, setNow] = useState(() => Date.now());
  const liveFlow = useLiveBridge((snapshot) => snapshot.flow);
  const logs = useLiveBridge((snapshot) => snapshot.logs);
  const { watchRun } = useLiveActions();

  const generation = useRef(0);
  const seenFlow = useRef<FlowView | null>(null);
  const seenLogs = useRef(new WeakSet<ShownLog>());

  const applyBody = (body: FlowView | null): void => {
    if (!body || body.key !== runKey) {
      return;
    }
    setFlow((current) => {
      const result = applyFlow(current, body, memory.current);
      memory.current = result.memory;
      return result.flow;
    });
    setError(null);
  };

  useEffect(() => {
    generation.current += 1;
    const mine = generation.current;
    memory.current = { ...memory.current, openReviews: [] };
    watchRun(runKey);
    getFlow(runKey)
      .then((body) => {
        if (generation.current === mine) {
          applyBody(body);
        }
      })
      .catch((cause: unknown) => {
        if (generation.current === mine) {
          setError(cause instanceof Error ? cause.message : 'run is missing');
        }
      });
    return () => {
      generation.current += 1;
      watchRun(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the load runs for a run key or a Retry, not for each render's callbacks
  }, [runKey, loads]);

  useEffect(() => {
    const fresh = logs.filter((entry) => !seenLogs.current.has(entry));
    fresh.forEach((entry) => seenLogs.current.add(entry));
    const reviews = fresh.filter((entry) => entry.key === runKey && entry.step.startsWith('code-review-'));
    // Record the logs before the flow is applied, as before.
    for (const entry of reviews) {
      memory.current = applyReviewLog(null, memory.current, entry).memory;
    }
    if (liveFlow && liveFlow !== seenFlow.current) {
      seenFlow.current = liveFlow;
      applyBody(liveFlow);
    }
    for (const entry of reviews) {
      setFlow((current) => {
        const next = applyReviewLog(current, memory.current, entry);
        memory.current = next.memory;
        return next.flow;
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- applyBody is rebuilt every render; the effect follows the live data
  }, [liveFlow, logs, runKey]);

  useEffect(() => {
    // An epic waiting for subtasks is not running, but its estimate still counts down.
    if (flow?.status !== 'running' && !flow?.eta?.doneAt) {
      return;
    }
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [flow?.status, flow?.eta?.doneAt]);

  let openMs = 0;
  if (flow) {
    const gap = memory.current.heldMs > 0 && !visitStored(flow.metrics.closedStarts, memory.current.heldStart);
    const staleStart = gap && flow.stepStartedAt !== null && flow.stepStartedAt === memory.current.heldStart;
    const live =
      flow.status === 'running' && flow.stepStartedAt && !staleStart ? openElapsed(flow.stepStartedAt, now) : 0;
    openMs = live + (gap ? memory.current.heldMs : 0);
  }

  const selected = runViewOf(pathname).step ?? (flow ? followedStep(flow) : null);

  const selectStep = (name: string): void => {
    if (!flow) {
      return;
    }
    go({ path: runPath(runKey, name === followedStep(flow) ? {} : { step: name }) });
  };

  const selectTab = (next: RunTab): void => go({ words: tabWords(next) });

  const follow = (): void => go({ path: runPath(runKey) });

  /**
   * Takes the address a command is given on, and returns the move to the run's path for when the command's answer comes:
   * it moves only while the address is still that one, so a step or a tab opened meanwhile stays open.
   */
  const followFromHere = (): (() => void) => {
    const given = window.location.pathname + window.location.search;
    return () => {
      if (window.location.pathname + window.location.search === given) follow();
    };
  };

  const applyWaiting = (next: FlowView): void => {
    if (next.status === 'running') {
      follow();
      memory.current = { ...memory.current, pinnedAt: next.updatedAt };
    }
    setFlow(next);
  };

  const reload = (): void => {
    setError(null);
    setLoads((count) => count + 1);
  };

  const commands = useRunCommands({
    flow,
    setFlow,
    setError,
    setNow,
    setReplay,
    setPending,
    memory,
    followFromHere,
  });

  return {
    ...commands,
    flow,
    setFlow,
    error,
    confirmStop,
    setConfirmStop,
    replay,
    setReplay,
    pending,
    setPending,
    selected,
    now,
    openMs,
    selectStep,
    tab: tabOf(words),
    selectTab,
    reload,
    applyWaiting,
  };
}
