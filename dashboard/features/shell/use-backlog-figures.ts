'use client';

import { useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { BacklogFiguresView } from '@contract/backlog/figures';
import { getBacklogFigures } from '../../lib/endpoints/backlog-endpoints';
import { useOnReconnect } from './live/use-on-reconnect';
import { useBacklogEvents } from './use-live-bridge';

interface BacklogFiguresState {
  figures: BacklogFiguresView | null;
  error: string | null;
}

/** The figures of every backlog, read again when any backlog event arrives and after a reconnect. */
export function useBacklogFigures(): BacklogFiguresState {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ['backlog-figures'],
    queryFn: () => getBacklogFigures(new Date().getTimezoneOffset()),
  });
  useBacklogEvents(() => {
    void client.invalidateQueries({ queryKey: ['backlog-figures'] });
  });
  useOnReconnect(
    useCallback(() => {
      void client.invalidateQueries({ queryKey: ['backlog-figures'] });
    }, [client]),
  );
  return { figures: query.data ?? null, error: query.error ? query.error.message : null };
}
