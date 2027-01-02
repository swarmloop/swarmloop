'use client';

import { useQueryClient } from '@tanstack/react-query';
import { applyChat, applyItems } from '@contract/backlog/apply-part';
import type { BacklogShown, BacklogView } from '@contract/backlog/backlog';
import type { BacklogChatView, BacklogItemsPart } from '@contract/backlog/chat';
import { getBacklog } from '../../../lib/endpoints/backlog-endpoints';
import { useSession } from '../../shell';
import { useAppliedQuery } from '../use-applied-query';

interface BacklogState {
  view: BacklogView | null;
  login: string | null;
  error: string | null;
  /** Applies the parts a write answered with to every view and chat of the backlog the page holds, as a live part. */
  onItems: (items: BacklogItemsPart) => void;
}

/** Whether the signed-in person owns the backlog the view shows: the one rule of who may change its milestones. */
export function isOwner(login: string | null, view: BacklogView): boolean {
  return login !== null && login === view.owner;
}

/**
 * One backlog with the signed-in login. The view holds the tasks of the milestone word it is read with, takes each
 * event of the backlog, and loads again after a reconnect; a null word reads no task rows.
 */
export function useBacklog(name: string, shown: BacklogShown | null): BacklogState {
  const client = useQueryClient();
  const query = useAppliedQuery<BacklogView>({
    key: ['backlog', name, shown],
    load: () => getBacklog(name, shown),
    apply: (view, entry) => (entry.items ? applyItems(view, entry.items) : view),
    heeds: (entry) => entry.backlog === name,
    keepPrevious: true,
  });
  // The signed-in person does not change with the backlog, so it is read once.
  const session = useSession();
  return {
    // The view of the last milestone stays while the next loads, never the view of another backlog.
    view: query.data?.name === name ? query.data : null,
    login: session.data?.user ?? null,
    error: query.error ? query.error.message : null,
    onItems: (items) => {
      client.setQueriesData<BacklogView>({ queryKey: ['backlog', name] }, (held) => held && applyItems(held, items));
      client.setQueriesData<BacklogChatView>(
        { queryKey: ['backlog-chat', name] },
        (held) => held && applyChat(held, { items }),
      );
    },
  };
}
