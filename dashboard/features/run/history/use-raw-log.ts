'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { eventMessages } from '@contract/readable-log/event-messages';
import type { RawLogEvent } from '@contract/readable-log/raw-page';
import type { LogMessage } from '@contract/readable-log/readable-log';
import { getRunTranscript } from '../../../lib/endpoints/endpoints';
import { useLiveMessage, useLiveWatch, useOnReconnect } from '../../shell';

/** The events one read after the last seq asks for: the server's largest page. */
const NEW_PAGE = 500;

/** The events an attempt's raw log holds so far, oldest first, and the seq to read earlier ones before. */
interface Held {
  id: string;
  events: RawLogEvent[];
  before: number | null;
}

/**
 * The raw log of one attempt of an agent step, built from its stored events: the last page when it opens, earlier pages
 * on request. While the attempt `running`, the page watches its transcript and adds the events of each part the socket
 * sends. After a reconnect it reads after the last seq held, page after page until one is short; pages already held are
 * not read again. `attemptId` null reads nothing. `messages` is null until the first page arrives.
 */
export function useRawLog(
  runKey: string,
  step: string,
  attemptId: string | null,
  running = false,
): { messages: LogMessage[] | null; hasEarlier: boolean; loadEarlier: () => void } {
  const id = attemptId ? `${runKey}/${step}/${attemptId}` : null;
  const [held, setHeld] = useState<Held | null>(null);
  const current = useRef<Held | null>(null);
  const reads = useRef<Promise<void>>(Promise.resolve());

  const keep = useCallback((next: Held | null) => {
    current.current = next;
    setHeld(next);
  }, []);

  useEffect(() => {
    keep(null);
    if (!id || !attemptId) {
      return;
    }
    let stopped = false;
    // The first read goes into the same line as the later ones, so a part that comes meanwhile is added after it.
    reads.current = reads.current.then(() =>
      getRunTranscript(runKey, step, { attempt: attemptId })
        .then((page) => {
          if (!stopped) keep({ id, events: page.events, before: page.before });
        })
        .catch(() => {
          // A log that cannot be read is shown empty, as a file log that cannot be read is.
          if (!stopped) keep({ id, events: [], before: null });
        }),
    );
    return () => {
      stopped = true;
    };
  }, [id, attemptId, runKey, step, keep]);

  const loadEarlier = useCallback(() => {
    const own = current.current;
    if (!own || own.before === null || !attemptId) {
      return;
    }
    reads.current = reads.current.then(async () => {
      const latest = current.current;
      if (!latest || latest.id !== own.id || latest.before === null) {
        return;
      }
      const page = await getRunTranscript(runKey, step, { attempt: attemptId, before: latest.before }).catch(
        () => null,
      );
      const now = current.current;
      if (page && now && now.id === latest.id) {
        keep({ ...now, events: [...page.events, ...now.events], before: page.before });
      }
    });
  }, [attemptId, runKey, step, keep]);

  // The events after the last seq held, page after page until one comes back short.
  const readNew = useCallback(() => {
    if (!attemptId) {
      return;
    }
    reads.current = reads.current.then(async () => {
      for (;;) {
        const own = current.current;
        if (!own || own.id !== id) {
          return;
        }
        const after = own.events.at(-1)?.event.seq ?? 0;
        const page = await getRunTranscript(runKey, step, { attempt: attemptId, after, limit: NEW_PAGE }).catch(
          () => null,
        );
        const now = current.current;
        if (!page || !now || now.id !== own.id) {
          return;
        }
        const last = now.events.at(-1)?.event.seq ?? 0;
        keep({ ...now, events: [...now.events, ...page.events.filter((entry) => entry.event.seq > last)] });
        if (page.events.length < NEW_PAGE) {
          return;
        }
      }
    });
  }, [attemptId, id, runKey, step, keep]);

  useLiveWatch('transcript', running && attemptId ? { key: runKey, step, attempt: attemptId } : null);
  useLiveMessage('transcript', (message) => {
    if (message.key !== runKey || message.step !== step || message.attempt !== attemptId) {
      return;
    }
    // A whole part is the attempt's last page: it adds only the events not held yet, so earlier pages stay.
    const added =
      'appended' in message.part ? message.part.appended : 'items' in message.part ? message.part.items : [];
    reads.current = reads.current.then(() => {
      const own = current.current;
      const last = own?.events.at(-1)?.event.seq ?? 0;
      const fresh = added.filter((entry) => entry.event.seq > last);
      if (own && own.id === id && fresh.length > 0) {
        keep({ ...own, events: [...own.events, ...fresh] });
      }
    });
  });
  // A reconnect may follow missed blocks.
  useOnReconnect(readNew);
  // The watch ends with the attempt, before the last blocks of its 500 ms window arrive: one read after the last seq takes them.
  const wasRunning = useRef(running);
  useEffect(() => {
    if (wasRunning.current && !running) {
      readNew();
    }
    wasRunning.current = running;
  }, [running, readNew]);

  const messages = useMemo(() => (held ? eventMessages(held.events) : null), [held]);
  return {
    messages: held && held.id === id ? messages : null,
    hasEarlier: (held?.before ?? null) !== null,
    loadEarlier,
  };
}
