'use client';

import { useEffect, useRef, useState } from 'react';
import type { ConversationView } from '@contract/backlog/plan-chat';
import type { ViewPart } from '@contract/views/live';
import { applyViewPart } from '@contract/views/live-parts';
import { getConversation } from '../../../lib/endpoints/endpoints';
import { useLiveMessage, useLiveWatch, useOnReconnect } from '../../shell';

/**
 * The conversation of a run. It is read when the Planner tab first mounts or a finished visit that waited for the planner is chosen (and on `retry`) and after a reconnect. Between
 * those the socket's `conversation` parts keep it current; a part that comes while a read runs is applied to that read's answer.
 */
export function useConversation(runKey: string): {
  view: ConversationView | null;
  error: string | null;
  /** The conversation is being fetched: there is neither a view nor an error yet. */
  loading: boolean;
  /** Fetch the conversation again after an error. */
  retry: () => void;
} {
  const [view, setView] = useState<ConversationView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  /** The parts that came while a read runs, or null while none runs. */
  const waiting = useRef<ViewPart<ConversationView>[] | null>(null);

  useEffect(() => {
    setView(null);
    setError(null);
  }, [runKey]);

  useEffect(() => {
    let stopped = false;
    const queued: ViewPart<ConversationView>[] = [];
    waiting.current = queued;
    getConversation(runKey)
      .then((body) => {
        if (!stopped) {
          setView(queued.reduce<ConversationView>((held, part) => applyViewPart(held, part) ?? held, body));
          setError(null);
        }
      })
      .catch((cause: unknown) => {
        if (!stopped) {
          setError(cause instanceof Error ? cause.message : 'conversation failed');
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
  }, [runKey, reload]);

  useLiveWatch('conversation', runKey);
  useLiveMessage('conversation', (message) => {
    if (message.key !== runKey) {
      return;
    }
    if (waiting.current) {
      waiting.current.push(message.part);
      return;
    }
    setView((current) => applyViewPart(current, message.part) ?? current);
  });
  // A reconnect may follow missed parts.
  useOnReconnect(() => setReload((count) => count + 1));

  const retry = (): void => {
    setError(null);
    setReload((count) => count + 1);
  };

  return { view, error, loading: view === null && error === null, retry };
}
