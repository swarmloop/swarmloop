import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CommandState, CommandView } from '@contract/commands/command';
import { ApiError } from '../../../lib/api';
import { getCommand } from '../../../lib/endpoints/endpoints';
import { useLiveMessage } from './bridge-hooks';
import { useOnReconnect } from './use-on-reconnect';

/** The ends that no watched command has claimed yet, which a page keeps: an end can reach the page before its answer does. */
const UNCLAIMED_KEPT = 20;

const ENDED_STATES: readonly CommandState[] = ['succeeded', 'failed', 'superseded'];

const isEnded = (view: CommandView): boolean => ENDED_STATES.includes(view.state);

/** A remove deletes its command with its run: a command that reads not found was a remove that succeeded. */
const removedView = (commandId: string): CommandView => ({
  commandId,
  type: 'remove',
  state: 'succeeded',
  value: null,
  error: null,
});

/**
 * Adds an ended view to the held ones. It keeps the view of every watched id, and only the newest `UNCLAIMED_KEPT` of the
 * other ends, so a page that watches nothing holds a bounded number of views.
 */
export function keepViews(held: readonly CommandView[], view: CommandView, watched: readonly string[]): CommandView[] {
  const all = [...held.filter((item) => item.commandId !== view.commandId), view];
  const claimed = all.filter((item) => watched.includes(item.commandId));
  const unclaimed = all.filter((item) => !watched.includes(item.commandId));
  return [...claimed, ...unclaimed.slice(-UNCLAIMED_KEPT)];
}

/**
 * The ended views of the watched commands, as they end: the part the server sends its actor. After a reconnect each watched
 * id is read once, which covers an end that came while the socket was down; a failed read waits for the next reconnect.
 */
export function useCommandViews(watched: readonly string[]): CommandView[] {
  const [views, setViews] = useState<CommandView[]>([]);
  const watchedRef = useRef(watched);
  useEffect(() => {
    watchedRef.current = watched;
  }, [watched]);
  const keep = useCallback((view: CommandView) => setViews((held) => keepViews(held, view, watchedRef.current)), []);

  useLiveMessage('command', (message) => {
    if ('view' in message.part && isEnded(message.part.view)) {
      keep(message.part.view);
    }
  });
  useOnReconnect(
    useCallback(() => {
      for (const id of watched) {
        getCommand(id)
          .then((view) => {
            if (isEnded(view)) {
              keep(view);
            }
          })
          .catch((cause: unknown) => {
            if (cause instanceof ApiError && cause.status === 404) {
              keep(removedView(id));
            }
          });
      }
    }, [watched, keep]),
  );

  return views;
}

/** The ended view of one command, or null while it runs or when no command is watched. */
export function useCommandOutcome(commandId: string | null): CommandView | null {
  const watched = useMemo(() => (commandId === null ? [] : [commandId]), [commandId]);
  return useCommandViews(watched).find((view) => view.commandId === commandId) ?? null;
}
