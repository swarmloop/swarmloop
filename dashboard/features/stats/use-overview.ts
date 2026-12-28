'use client';

import { useCallback, useEffect, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { OverviewView } from '@contract/api';
import { getOverview } from '../../lib/endpoints/endpoints';
import { useLiveActions, useLiveBridge, useOnReconnect } from '../shell';

/**
 * The Overview: read once, asked of the live socket for the same time zone, kept current through the `overview` event,
 * and read again on a reconnect.
 */
export function useOverview(): OverviewView | undefined {
  const client = useQueryClient();
  const { watchOverview, unwatchOverview } = useLiveActions();
  const tz = new Date(Date.now()).getTimezoneOffset();
  const key = useMemo(() => ['overview', tz], [tz]);
  const live = useLiveBridge((snapshot) => snapshot.overview);
  const query = useQuery({ queryKey: key, queryFn: () => getOverview(tz) });

  // The watch ends with the page: the server answers no Overview to a client that shows none.
  useEffect(() => {
    watchOverview(tz);
    return unwatchOverview;
  }, [watchOverview, unwatchOverview, tz]);

  // An answer still on its way is older than the event: drop it before the event's view is set.
  useEffect(() => {
    if (live !== null) {
      void client.cancelQueries({ queryKey: key }).then(() => client.setQueryData(key, live));
    }
  }, [client, live, key]);

  const reread = useCallback(() => {
    void client.invalidateQueries({ queryKey: key }, { cancelRefetch: false });
  }, [client, key]);
  useOnReconnect(reread);

  return query.data;
}
