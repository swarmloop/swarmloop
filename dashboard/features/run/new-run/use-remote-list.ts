import { useCallback, useEffect, useRef, useState } from 'react';
import type { RemoteListView } from '@contract/api';
import { applyListPart, applyViewPart } from '@contract/views/live-parts';
import { remoteEntryKey, remoteOwnerKey, type RemoteListPart } from '@contract/views/live';
import { listRemote, refreshRemote } from '../../../lib/endpoints/endpoints';
import { useLiveMessage, useLiveWatch, useOnReconnect } from '../../shell';

/**
 * The list after a part: a part with all three of its parts whole gives the whole list; any other part is laid over
 * the held list and gives nothing while none is held.
 */
function applyRemotePart(current: RemoteListView | null, part: RemoteListPart): RemoteListView | null {
  const { repositories, owners, rest } = part;
  if (repositories && 'items' in repositories && owners && 'items' in owners && rest && 'view' in rest) {
    return { ...rest.view, repositories: repositories.items, owners: owners.items };
  }
  if (!current) {
    return null;
  }
  const next = rest ? applyViewPart(current, rest) : current;
  return {
    ...(next ?? current),
    repositories:
      (repositories && applyListPart(current.repositories, repositories, remoteEntryKey)) ?? current.repositories,
    owners: (owners && applyListPart(current.owners, owners, remoteOwnerKey)) ?? current.owners,
  };
}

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
 * The remote repositories: the stored list is read when the dialog opens and after a reconnect. While the dialog is open the
 * page watches `remote` and applies each part the socket sends; a part that comes during a read is applied to that read's answer.
 */
export function useRemoteList(open: boolean): RemoteList {
  const [remote, setRemote] = useState<RemoteListView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latestRead = useRef(0);
  const reading = useRef(false);
  const held = useRef<RemoteListView | null>(null);
  const meanwhile = useRef<RemoteListPart[]>([]);

  const keep = useCallback((view: RemoteListView | null): void => {
    held.current = view;
    setRemote(view);
  }, []);

  const read = useCallback(
    (load: () => Promise<RemoteListView>): void => {
      latestRead.current += 1;
      const id = latestRead.current;
      reading.current = true;
      meanwhile.current = [];
      load()
        .then((view) => {
          if (id !== latestRead.current) {
            return;
          }
          reading.current = false;
          keep(
            meanwhile.current.reduce<RemoteListView>((answer, part) => applyRemotePart(answer, part) ?? answer, view),
          );
          setError(null);
        })
        .catch((cause: unknown) => {
          if (id === latestRead.current) {
            reading.current = false;
            setError(cause instanceof Error ? cause.message : 'remote list failed');
          }
        });
    },
    [keep],
  );
  const reload = useCallback(() => read(listRemote), [read]);
  const refresh = useCallback(() => {
    setError(null);
    read(refreshRemote);
  }, [read]);

  useLiveWatch('remote', open ? {} : null);
  useLiveMessage('remote', ({ part }) => {
    if (reading.current) {
      meanwhile.current.push(part);
      return;
    }
    const next = applyRemotePart(held.current, part);
    if (next !== null) {
      keep(next);
    }
  });

  useEffect(() => {
    if (open) {
      reload();
    }
  }, [open, reload]);
  useOnReconnect(
    useCallback(() => {
      if (open) {
        reload();
      }
    }, [open, reload]),
  );

  return { remote, error, reload, refresh };
}
