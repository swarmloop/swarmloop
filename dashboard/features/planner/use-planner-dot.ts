'use client';

import { useCallback, useEffect, useState } from 'react';
import { useBacklogs } from '../backlogs';
import { useBacklogLastMessage, useSidePanel } from '../shell';

const OPENED_KEY = 'swarmloop.planner.opened';

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // A browser that keeps nothing still shows the planner; it only forgets when each backlog was last opened.
  }
}

function readOpened(): Record<string, string> {
  try {
    const stored: unknown = JSON.parse(read(OPENED_KEY) ?? '{}');
    return typeof stored === 'object' && stored !== null ? (stored as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function laterOf(first: string | null, second: string | null): string | null {
  if (first === null || second === null) return first ?? second;
  return Date.parse(second) > Date.parse(first) ? second : first;
}

/**
 * Whether a backlog has a message newer than the last time the person opened the planner on it. The newest message
 * time comes from the backlog list, which the page already loads, and the `backlog` socket event raises it
 * live; neither reads the backlog page or its chat. While the panel is open on the backlog, what arrives counts as seen.
 * `markOpened` records the time of the newest message as seen. The last open is read in the same render as the name, so
 * the dot is never drawn against no last open or another backlog's.
 */
export function usePlannerDot(name: string | null): { dot: boolean; markOpened: () => void } {
  const { panel } = useSidePanel();
  const { backlogs } = useBacklogs();
  const listed = backlogs.find((backlog) => backlog.name === name)?.lastMessageAt ?? null;
  const last = laterOf(listed, useBacklogLastMessage(name ?? ''));
  const [, setStamp] = useState(0);
  const opened = name === null ? null : (readOpened()[name] ?? null);
  const open = panel?.kind === 'planner' && name !== null;
  const markOpened = useCallback(() => {
    if (name === null) return;
    write(OPENED_KEY, JSON.stringify({ ...readOpened(), [name]: last ?? new Date().toISOString() }));
    setStamp((count) => count + 1);
  }, [name, last]);
  useEffect(() => {
    if (open) markOpened();
  }, [open, markOpened]);
  const dot = last !== null && (opened === null || Date.parse(last) > Date.parse(opened));
  return { dot: dot && !open, markOpened };
}
