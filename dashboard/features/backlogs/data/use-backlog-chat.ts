'use client';

import { useQueryClient } from '@tanstack/react-query';
import { applyChat } from '@contract/backlog/apply-part';
import type { BacklogChatView } from '@contract/backlog/chat';
import { getBacklogChat } from '../../../lib/endpoints/backlog-endpoints';
import { useAppliedQuery } from '../use-applied-query';

interface BacklogChatState {
  chat: BacklogChatView | null;
  /** Keeps the chat an action answered with, until the next load. */
  onChat: (chat: BacklogChatView) => void;
}

/** The planner chat of a backlog with its events and the names of the tasks they mention, read on its own. */
export function useBacklogChat(name: string): BacklogChatState {
  const client = useQueryClient();
  const key = ['backlog-chat', name];
  const query = useAppliedQuery<BacklogChatView>({
    key,
    load: () => getBacklogChat(name),
    apply: applyChat,
    heeds: (entry) => entry.backlog === name,
  });
  return {
    chat: query.data ?? null,
    onChat: (chat) => client.setQueryData<BacklogChatView>(key, chat),
  };
}
