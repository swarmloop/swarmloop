'use client';

import { useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { BacklogFiguresView } from '@contract/backlog/figures';
import { applyViewPart } from '@contract/views/live-parts';
import { getBacklogFigures } from '../../lib/endpoints/backlog-endpoints';
import { useOnReconnect } from './live/use-on-reconnect';
import { useLiveMessage, useLiveWatch } from './use-live-bridge';

interface BacklogFiguresState {
  figures: BacklogFiguresView | null;
  error: string | null;
}

const queryKey = ['backlog-figures'];

/** The figures of every backlog: read on open, kept current by the parts of the watched `figures` read, read again after a reconnect. */
export function useBacklogFigures(): BacklogFiguresState {
  const client = useQueryClient();
  const tz = new Date().getTimezoneOffset();
  const query = useQuery({ queryKey, queryFn: () => getBacklogFigures(tz) });
  useLiveWatch('figures', { tz });
  // A read still on its way is older than the part: drop it before the part is applied.
  useLiveMessage('figures', (message) => {
    if (message.tz !== tz) return;
    void client.cancelQueries({ queryKey }).then(() => {
      client.setQueryData<BacklogFiguresView | null>(
        queryKey,
        (held) => applyViewPart(held ?? null, message.part) ?? held,
      );
    });
  });
  useOnReconnect(
    useCallback(() => {
      void client.invalidateQueries({ queryKey });
    }, [client]),
  );
  return { figures: query.data ?? null, error: query.error ? query.error.message : null };
}
