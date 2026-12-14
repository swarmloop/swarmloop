'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { eventMessages } from '@contract/readable-log/event-messages';
import type { RawLogEvent } from '@contract/readable-log/raw-page';
import type { LogMessage } from '@contract/readable-log/readable-log';
import { getRunTranscript } from '../../../lib/endpoints/endpoints';
import { useLiveBridge, useOnReconnect } from '../../shell';

const POLL_MS = 3000;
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
 * on request. A running step adds its new blocks on the step-event push, after a reconnect and, while it runs with the socket down, every 3 s: each time with a read after the
 * last seq held, page after page until one is short; pages already held are not read again. `attemptId` null reads nothing. `messages` is null until the first page arrives.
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
    // The first read goes into the same line as the later ones, so a push that comes meanwhile reads after it.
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

  const pushed = useLiveBridge((snapshot) => snapshot.events);
  const connected = useLiveBridge((snapshot) => snapshot.connected);
  useEffect(() => {
    if (pushed && pushed.key === runKey && pushed.step === step) {
      readNew();
    }
    // A push is read once: the effect depends on the push, not on what the page holds.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pushed]);
  // A reconnect may follow missed blocks.
  useOnReconnect(readNew);
  useEffect(() => {
    if (!running || connected) {
      return;
    }
    const timer = setInterval(readNew, POLL_MS);
    return () => clearInterval(timer);
  }, [readNew, running, connected]);

  const messages = useMemo(() => (held ? eventMessages(held.events) : null), [held]);
  return {
    messages: held && held.id === id ? messages : null,
    hasEarlier: (held?.before ?? null) !== null,
    loadEarlier,
  };
}
