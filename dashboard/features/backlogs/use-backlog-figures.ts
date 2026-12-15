'use client';

import { useCallback, useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { BacklogFiguresView } from '@contract/backlog/figures';
import { getBacklogFigures } from '../../lib/endpoints/backlog-endpoints';
import { useLiveBridge, useOnReconnect } from '../shell';

interface BacklogFiguresState {
  figures: BacklogFiguresView | null;
  error: string | null;
}

/** The figures of every backlog, read again when any backlog's stamp moves and after a reconnect. */
export function useBacklogFigures(): BacklogFiguresState {
  const stamp = useLiveBridge((snapshot) =>
    Object.values(snapshot.backlogStamps).reduce((sum, value) => sum + value, 0),
  );
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ['backlog-figures'],
    queryFn: () => getBacklogFigures(new Date().getTimezoneOffset()),
  });
  const seen = useRef(stamp);
  useEffect(() => {
    if (seen.current !== stamp) {
      seen.current = stamp;
      void client.invalidateQueries({ queryKey: ['backlog-figures'] });
    }
  }, [client, stamp]);
  useOnReconnect(
    useCallback(() => {
      void client.invalidateQueries({ queryKey: ['backlog-figures'] });
    }, [client]),
  );
  return { figures: query.data ?? null, error: query.error ? query.error.message : null };
}
