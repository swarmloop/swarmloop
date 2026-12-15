'use client';

import { useCallback, useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { BacklogSummary } from '@contract/backlog/backlog';
import { listBacklogs } from '../../../lib/endpoints/backlog-endpoints';
import { useLiveBridge, useOnReconnect } from '../../shell';

interface BacklogsState {
  backlogs: BacklogSummary[];
  loaded: boolean;
  error: string | null;
}

/** The backlogs, loaded again when any backlog's stamp moves and after a reconnect. */
export function useBacklogs(): BacklogsState {
  const stamp = useLiveBridge((snapshot) =>
    Object.values(snapshot.backlogStamps).reduce((sum, value) => sum + value, 0),
  );
  const client = useQueryClient();
  const query = useQuery({ queryKey: ['backlogs'], queryFn: listBacklogs });
  const seen = useRef(stamp);
  useEffect(() => {
    if (seen.current !== stamp) {
      seen.current = stamp;
      void client.invalidateQueries({ queryKey: ['backlogs'] });
    }
  }, [client, stamp]);
  useOnReconnect(
    useCallback(() => {
      void client.invalidateQueries({ queryKey: ['backlogs'] });
    }, [client]),
  );
  return {
    backlogs: query.data ?? [],
    loaded: query.data !== undefined,
    error: query.error ? query.error.message : null,
  };
}
