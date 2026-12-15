'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { BacklogView } from '@contract/backlog/backlog';
import type { BacklogChatView } from '@contract/backlog/chat';
import { getBacklog, getBacklogChat } from '../../../lib/endpoints/backlog-endpoints';
import { getSession } from '../../../lib/endpoints/endpoints';
import { applyToPage, type BacklogPage } from './apply-backlog-part';
import { useAppliedQuery } from '../use-applied-query';

interface BacklogState {
  view: BacklogView | null;
  chat: BacklogChatView | null;
  login: string | null;
  error: string | null;
  /** Keeps the view an action answered with, until the next load. */
  onView: (view: BacklogView) => void;
  /** Keeps the chat an action answered with, until the next load. */
  onChat: (chat: BacklogChatView) => void;
}

/** One backlog with its chat and the signed-in login; the view and chat load once, take each event of the backlog, and load again after a reconnect. */
export function useBacklog(name: string): BacklogState {
  const client = useQueryClient();
  const key = ['backlog', name];
  const query = useAppliedQuery<BacklogPage>({
    key,
    load: async () => {
      const [view, chat] = await Promise.all([getBacklog(name), getBacklogChat(name)]);
      return { view, chat };
    },
    apply: applyToPage,
    heeds: (entry) => entry.backlog === name,
  });
  // The signed-in person does not change with the backlog, so it is read once.
  const session = useQuery({ queryKey: ['session'], queryFn: getSession, staleTime: Infinity });
  const keep = (change: Partial<BacklogPage>): void => {
    client.setQueryData<BacklogPage>(key, (current) => (current ? { ...current, ...change } : current));
  };
  return {
    view: query.data?.view ?? null,
    chat: query.data?.chat ?? null,
    login: session.data?.user ?? null,
    error: query.error ? query.error.message : null,
    onView: (view) => keep({ view }),
    onChat: (chat) => keep({ chat }),
  };
}
