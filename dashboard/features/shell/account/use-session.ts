'use client';

import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import type { MeView } from '@contract/api';
import { getSession } from '../../../lib/endpoints/endpoints';
import { useOnReconnect } from '../live/use-on-reconnect';

/** The signed-in person: one read of `/auth/me` shared by every page part that shows it, and read again only after a reconnect. */
export function useSession(): UseQueryResult<MeView> {
  const client = useQueryClient();
  // The parts that share the read each ask for it again; one already in flight is kept, so a reconnect makes one request.
  useOnReconnect(() => void client.invalidateQueries({ queryKey: ['session'] }, { cancelRefetch: false }));
  return useQuery({ queryKey: ['session'], queryFn: getSession, staleTime: Infinity });
}
