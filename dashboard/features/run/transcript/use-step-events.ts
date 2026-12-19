'use client';

import { useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { StepEvent } from '@contract/steps/step-events';
import { applyListPart } from '@contract/views/live-parts';
import { getStepEvents } from '../../../lib/endpoints/endpoints';
import { useLiveMessage, useOnReconnect } from '../../shell';

const seqOf = (event: StepEvent): string => String(event.seq);

/**
 * Every event of a step (of the run when `step` is null), in `seq` order. `events` is null while they load, and when there is no cursor yet. The list is read
 * when the cursor first shows, and again after a reconnect: only the events past the last held `seq` are read and appended. After that the `events` parts
 * of the socket extend it. A part that comes while a read runs is added to that read's answer when it ends.
 */
export function useStepEvents(
  runKey: string,
  step: string | null,
  cursor: number | null,
): { events: StepEvent[] | null; error: string | null; retry: () => void } {
  const client = useQueryClient();
  const queryKey = [runKey, step];
  /** The events that parts brought while the read runs, or null while none runs. */
  const waiting = useRef<StepEvent[] | null>(null);
  const query = useQuery({
    queryKey,
    queryFn: async () => {
      waiting.current = [];
      try {
        const held = client.getQueryData<StepEvent[]>(queryKey) ?? [];
        const events = [...held];
        let after = events.length > 0 ? events[events.length - 1].seq : 0;
        for (;;) {
          const page = await getStepEvents(runKey, step, after);
          events.push(...page.events.filter((event) => event.seq > after));
          if (page.next === null) {
            return applyListPart(events, { appended: waiting.current }, seqOf) ?? events;
          }
          after = page.next;
        }
      } finally {
        waiting.current = null;
      }
    },
    enabled: cursor !== null,
  });
  const { refetch } = query;

  useLiveMessage('events', (message) => {
    if (message.key !== runKey || (step !== null && message.step !== step)) {
      return;
    }
    if (waiting.current) {
      waiting.current = [...waiting.current, ...('appended' in message.part ? message.part.appended : [])];
      return;
    }
    client.setQueryData<StepEvent[]>(queryKey, (held) => {
      const next = held ? applyListPart(held, message.part, seqOf) : null;
      return next?.sort((left, right) => left.seq - right.seq) ?? undefined;
    });
  });
  // A reconnect may follow missed events. Nothing held means the first read is still to come (or under way).
  useOnReconnect(() => {
    if (client.getQueryData(queryKey) !== undefined) {
      void refetch();
    }
  });

  if (query.error) {
    return { events: null, error: query.error.message, retry: () => void refetch() };
  }
  return { events: query.data ?? null, error: null, retry: () => void refetch() };
}
