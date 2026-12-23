'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { LogPage } from '@contract/api';
import type { LogMessage } from '@contract/readable-log/readable-log';
import type { LogPaging } from '../../../lib/api';

/** The bytes a log window loads first, and each time the person scrolls up for more. */
export const LOG_CHUNK = 128 * 1024;

/** The line that says how much of a log is left out before the part shown. */
export function leftOutLine(from: number): string {
  return `… ${from} bytes of earlier output are not shown\n`;
}

/** Reads one part of one log; null when the server has none. */
type ReadLog = (paging: LogPaging) => Promise<LogPage | null>;

interface Loaded {
  id: string;
  /** Where the loaded text starts in the log file, in bytes. */
  from: number;
  /** Null when the server has no log. */
  text: string | null;
  /** The text read into messages by the server; empty when the server has no log. */
  messages: LogMessage[];
}

/**
 * A log read in parts by byte offset: the last part when `id` is set or changes, earlier parts on request. `id` names
 * the log and its size, so a log that grew is read again; null reads nothing.
 */
export function usePagedLog(
  id: string | null,
  read: ReadLog,
): {
  text: string | null | undefined;
  messages: LogMessage[];
  from: number;
  hasEarlier: boolean;
  loadEarlier: () => void;
} {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const loading = useRef(false);
  const reading = useRef(read);
  reading.current = read;

  useEffect(() => {
    setLoaded(null);
    if (!id) {
      return;
    }
    let stopped = false;
    reading
      .current({ size: LOG_CHUNK })
      .then(
        (page) =>
          !stopped &&
          setLoaded({ id, from: page?.from ?? 0, text: page?.text ?? null, messages: page?.messages ?? [] }),
      )
      .catch(() => undefined);
    return () => {
      stopped = true;
    };
  }, [id]);

  const current = loaded && loaded.id === id ? loaded : null;
  const loadEarlier = useCallback(() => {
    if (!current || current.from <= 0 || loading.current) {
      return;
    }
    loading.current = true;
    reading
      .current({ before: current.from, size: LOG_CHUNK })
      .then(
        (page) =>
          page &&
          setLoaded({
            ...current,
            from: page.from,
            text: page.text + (current.text ?? ''),
            messages: [...(page.messages ?? []), ...current.messages],
          }),
      )
      .catch(() => undefined)
      .finally(() => {
        loading.current = false;
      });
  }, [current]);

  return {
    text: current ? current.text : undefined,
    messages: current?.messages ?? [],
    from: current?.from ?? 0,
    hasEarlier: (current?.from ?? 0) > 0,
    loadEarlier,
  };
}
