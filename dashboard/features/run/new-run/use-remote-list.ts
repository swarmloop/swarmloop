import { useCallback, useEffect, useRef, useState } from 'react';
import type { RemoteListView } from '@contract/api';
import { listRemote, refreshRemote } from '../../../lib/endpoints/endpoints';
import { useCommandEnds, useOnReconnect } from '../../shell';

interface RemoteList {
  remote: RemoteListView | null;
  /** The message of the last read that failed; the last list stays. */
  error: string | null;
  /** Reads the server's stored list again; it does not reach the code host. */
  reload: () => void;
  /** Clears the error and lists the code host now. */
  refresh: () => void;
}

/**
 * The remote repositories: the stored list is read when the dialog opens, after a reconnect and whenever a command of no run ends
 * (a refresh, or a create that adds a repository). A read that was in flight when a command ended is dropped.
 */
export function useRemoteList(open: boolean): RemoteList {
  const [remote, setRemote] = useState<RemoteListView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ends = useCommandEnds();
  const latestRead = useRef(0);

  const read = useCallback((load: () => Promise<RemoteListView>): void => {
    latestRead.current += 1;
    const id = latestRead.current;
    load()
      .then((view) => {
        if (id !== latestRead.current) {
          return;
        }
        setRemote(view);
        setError(null);
      })
      .catch((cause: unknown) => {
        if (id === latestRead.current) {
          setError(cause instanceof Error ? cause.message : 'remote list failed');
        }
      });
  }, []);
  const reload = useCallback(() => read(listRemote), [read]);
  const refresh = useCallback(() => {
    setError(null);
    read(refreshRemote);
  }, [read]);

  useEffect(() => {
    if (open) {
      reload();
    }
  }, [open, reload]);
  const seen = useRef(ends);
  useEffect(() => {
    if (seen.current !== ends) {
      seen.current = ends;
      if (open) {
        reload();
      }
    }
  }, [open, ends, reload]);
  useOnReconnect(
    useCallback(() => {
      if (open) {
        reload();
      }
    }, [open, reload]),
  );

  return { remote, error, reload, refresh };
}
