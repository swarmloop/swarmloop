'use client';

import { useCallback, useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useBacklogs } from '../backlogs';
import { useBacklogLastMessage, useSidePanel } from '../shell';

const CHOSEN_KEY = 'swarmloop.planner.backlog';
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
    // A browser that keeps nothing still shows the planner; it only forgets the choice.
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

/** Keeps the backlog the person chose last, so a screen of no backlog opens the planner on it. */
export function rememberBacklog(name: string): void {
  write(CHOSEN_KEY, name);
}

function laterOf(first: string | null, second: string | null): string | null {
  if (first === null || second === null) return first ?? second;
  return Date.parse(second) > Date.parse(first) ? second : first;
}

/**
 * The backlog the planner talks to: the open panel's own, else the one of the `/backlogs/<name>` route, else the last
 * chosen one that still exists, else the first. Once the list is loaded, a name it does not hold (a deleted backlog)
 * is skipped. Null when there is no backlog.
 */
export function usePlannerTarget(): string | null {
  const { panel } = useSidePanel();
  const pathname = usePathname();
  const { backlogs, loaded } = useBacklogs();
  const names = backlogs.map((backlog) => backlog.name);
  const holds = (name: string | null): name is string => name !== null && (!loaded || names.includes(name));
  const opened = panel?.kind === 'planner' ? panel.backlog : null;
  if (holds(opened)) return opened;
  const routed = pathname.match(/^\/backlogs\/([^/]+)/)?.[1];
  const routedName = routed ? decodeURIComponent(routed) : null;
  if (holds(routedName)) return routedName;
  const chosen = read(CHOSEN_KEY);
  if (chosen !== null && names.includes(chosen)) return chosen;
  return names[0] ?? null;
}

/**
 * Whether a backlog has a message newer than the last time the person opened the planner on it. The newest message
 * time comes from the backlog list, which the planner target already loads, and the `backlog` socket event raises it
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
