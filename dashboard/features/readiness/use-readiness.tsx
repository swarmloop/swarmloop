'use client';

import type { ReactElement, ReactNode } from 'react';
import { createContext, useCallback, useContext, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ReadinessItem, ReadinessPart, ReadinessView } from '@contract/views/readiness';
import { applyListPart } from '@contract/views/live-parts';
import { getReadiness } from '../../lib/endpoints/endpoints';
import { useLiveMessage, useLiveWatch, useOnReconnect } from '../shell';

interface Readiness {
  items: ReadinessItem[];
  /** The first item that fails: a run cannot start while there is one. Null when none fails, and when the report cannot be read. */
  blocker: ReadinessItem | null;
  /** The text of a failed request for the report. */
  error: string | null;
  /** True while the first report is still being built or fetched. */
  loading: boolean;
  /** True when a report is held and the last refresh failed. */
  refreshFailed: boolean;
  /** When the held report's result last changed; null when none is held or it has no time yet. */
  changedAt: string | null;
}

/** Without a provider nothing is known, so nothing blocks. */
const ReadinessContext = createContext<Readiness>({
  items: [],
  blocker: null,
  error: null,
  loading: false,
  refreshFailed: false,
  changedAt: null,
});

const KEY = ['readiness'];

/** True for a part that carries the whole list of items, which needs no report held. */
const isWhole = (part: ReadinessPart): boolean => part.items !== undefined && 'items' in part.items;

/** The report after a part: the items it names laid over the held ones by id, and the time it was built. */
function applyReadinessPart(held: ReadinessView | null, part: ReadinessPart): ReadinessView | null {
  if (part.items && 'items' in part.items) {
    return { items: part.items.items, changedAt: part.changedAt };
  }
  if (!held) {
    return null;
  }
  const items = part.items ? applyListPart(held.items, part.items, (item) => item.id) : held.items;
  return { items: items ?? held.items, changedAt: part.changedAt };
}

/**
 * The report is read once when the provider mounts and kept current by the parts of its own answer that the socket sends.
 * It is read again after a reconnect, and at no other time.
 */
export function ReadinessProvider({ children }: { children: ReactNode }): ReactElement {
  const client = useQueryClient();
  const query = useQuery({ queryKey: KEY, queryFn: getReadiness, refetchOnWindowFocus: false });
  useLiveWatch('readiness', {});
  useLiveMessage('readiness', ({ part }) => {
    // A part of changes means nothing before a whole report is held.
    if (!isWhole(part) && !client.getQueryData<ReadinessView>(KEY)) {
      return;
    }
    // An answer still on its way is older than the part: drop it before the part is applied.
    void client.cancelQueries({ queryKey: KEY }).then(() => {
      const next = applyReadinessPart(client.getQueryData<ReadinessView>(KEY) ?? null, part);
      if (next) {
        client.setQueryData(KEY, next);
      }
    });
  });
  const reread = useCallback(() => {
    void client.invalidateQueries({ queryKey: KEY }, { cancelRefetch: false });
  }, [client]);
  useOnReconnect(reread);
  const value = useMemo<Readiness>(() => {
    const report = query.data;
    const items = report?.items ?? [];
    const failed = query.error !== null;
    const message = query.error instanceof Error ? query.error.message : 'api is not reachable';
    return {
      items,
      blocker: items.find((item) => item.status === 'fail') ?? null,
      error: failed && !report ? message : null,
      loading: !failed && (!report || (items.length === 0 && report.changedAt === null)),
      refreshFailed: failed && report !== undefined,
      changedAt: report?.changedAt ?? null,
    };
  }, [query.data, query.error]);
  return <ReadinessContext.Provider value={value}>{children}</ReadinessContext.Provider>;
}

export function useReadiness(): Readiness {
  return useContext(ReadinessContext);
}
