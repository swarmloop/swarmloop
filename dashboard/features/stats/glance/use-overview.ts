'use client';

import { useCallback, useEffect, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { OverviewRange, OverviewView } from '@contract/api';
import { getOverview } from '../../../lib/endpoints/endpoints';
import { useLiveActions, useLiveBridge, useOnReconnect } from '../../shell';

/**
 * The Overview of a range: read once, asked of the live socket for the same range and time zone, kept current through
 * the `overview` event, and read again on a reconnect and when the range changes.
 */
export function useOverview(range: OverviewRange): OverviewView | undefined {
  const client = useQueryClient();
  const { watchOverview, unwatchOverview } = useLiveActions();
  const tz = new Date(Date.now()).getTimezoneOffset();
  const key = useMemo(() => ['overview', range, tz], [range, tz]);
  const live = useLiveBridge((snapshot) => snapshot.overview);
  const query = useQuery({ queryKey: key, queryFn: () => getOverview(range, tz) });

  // The watch ends with the page: the server answers no Overview to a client that shows none.
  useEffect(() => {
    watchOverview(range, tz);
    return unwatchOverview;
  }, [watchOverview, unwatchOverview, range, tz]);

  // An answer still on its way is older than the event: drop it before the event's view is set.
  useEffect(() => {
    if (live !== null && live.range === range) {
      void client.cancelQueries({ queryKey: key }).then(() => client.setQueryData(key, live));
    }
  }, [client, live, range, key]);

  const reread = useCallback(() => {
    void client.invalidateQueries({ queryKey: key }, { cancelRefetch: false });
  }, [client, key]);
  useOnReconnect(reread);

  return query.data;
}
