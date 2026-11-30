'use client';

import { useCallback, useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import type { BacklogChatView } from '@contract/backlog/chat';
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

/** The newest time of a chat's messages, or null for none. */
export function lastMessageOf(chat: BacklogChatView | null): string | null {
  return chat?.messages.reduce<string | null>((newest, message) => laterOf(newest, message.createdAt), null) ?? null;
}

function laterOf(first: string | null, second: string | null): string | null {
  if (first === null || second === null) return first ?? second;
  return Date.parse(second) > Date.parse(first) ? second : first;
}

/**
 * The backlog the planner talks to: the open panel's own, else the one of the `/backlogs/<name>` route, else the last
 * chosen one that still exists, else the first. Null when there is no backlog.
 */
export function usePlannerTarget(): string | null {
  const { panel } = useSidePanel();
  const pathname = usePathname();
  const { backlogs } = useBacklogs();
  const names = backlogs.map((backlog) => backlog.name);
  if (panel?.kind === 'planner' && panel.backlog !== null) return panel.backlog;
  const routed = pathname.match(/^\/backlogs\/([^/]+)/)?.[1];
  if (routed) return decodeURIComponent(routed);
  const chosen = read(CHOSEN_KEY);
  if (chosen !== null && names.includes(chosen)) return chosen;
  return names[0] ?? null;
}

/**
 * Whether a backlog has a message newer than the last time the person opened the planner on it. `chatLastAt` is the newest
 * message the chat read holds; the `backlog` socket event raises it live. While the panel is open on the backlog, what
 * arrives counts as seen. `markOpened` records the time of the newest message as seen.
 */
export function usePlannerDot(
  name: string | null,
  chatLastAt: string | null,
): { dot: boolean; markOpened: () => void } {
  const { panel } = useSidePanel();
  const live = useBacklogLastMessage(name ?? '');
  const last = laterOf(chatLastAt, live);
  const [opened, setOpened] = useState<string | null>(null);
  const [stamp, setStamp] = useState(0);
  const open = panel?.kind === 'planner' && name !== null;
  const markOpened = useCallback(() => {
    if (name === null) return;
    write(OPENED_KEY, JSON.stringify({ ...readOpened(), [name]: last ?? new Date().toISOString() }));
    setStamp((count) => count + 1);
  }, [name, last]);
  useEffect(() => {
    if (open) markOpened();
  }, [open, markOpened]);
  useEffect(() => {
    setOpened(name === null ? null : (readOpened()[name] ?? null));
  }, [name, stamp]);
  const dot = last !== null && (opened === null || Date.parse(last) > Date.parse(opened));
  return { dot: dot && !open, markOpened };
}
