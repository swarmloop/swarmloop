'use client';

import { useCallback, useRef } from 'react';
import { keepPreviousData, useQuery, useQueryClient, type QueryKey, type UseQueryResult } from '@tanstack/react-query';
import type { LiveBacklog } from '@contract/backlog/chat';
import { useBacklogEvents, useOnReconnect } from '../shell';

/**
 * A query that loads once and then applies each `backlog` event to what it holds, and loads again only after a
 * reconnect. An event that arrives while it loads is applied after the load lands, so none is lost. What it holds is
 * dropped when no component reads it, so the next one loads it fresh.
 */
export function useAppliedQuery<T>(options: {
  key: QueryKey;
  load: () => Promise<T>;
  /** What the held value becomes after an event; the same event applied twice gives the same value. */
  apply: (held: T, entry: LiveBacklog) => T;
  /** Whether an event is about what the query holds. */
  heeds: (entry: LiveBacklog) => boolean;
  /** Whether the last value stays shown while the next key loads, as when the page changes the milestone it reads. */
  keepPrevious?: boolean;
}): UseQueryResult<T> {
  const { key, load, apply, heeds, keepPrevious = false } = options;
  const client = useQueryClient();
  const loading = useRef(false);
  const buffered = useRef<LiveBacklog[]>([]);
  const query = useQuery({
    queryKey: key,
    queryFn: async (): Promise<T> => {
      loading.current = true;
      buffered.current = [];
      try {
        const loaded: T = await load();
        return buffered.current.reduce<T>((held, entry) => apply(held, entry), loaded);
      } finally {
        loading.current = false;
        buffered.current = [];
      }
    },
    staleTime: Infinity,
    gcTime: 0,
    ...(keepPrevious ? { placeholderData: keepPreviousData } : {}),
  });
  useBacklogEvents((entry) => {
    if (!heeds(entry)) return;
    if (loading.current) buffered.current.push(entry);
    else client.setQueryData<T>(key, (held) => (held === undefined ? held : apply(held, entry)));
  });
  useOnReconnect(
    useCallback(() => {
      void client.invalidateQueries({ queryKey: key });
    }, [client, key]),
  );
  return query;
}
