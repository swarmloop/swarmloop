import { useCallback, useState } from 'react';
import type { CommandView } from '@contract/commands/command';
import { getCommand } from '../../../lib/endpoints/endpoints';
import { useLiveMessage } from './bridge-hooks';
import { useOnReconnect } from './use-on-reconnect';

const isEnded = (view: CommandView): boolean => view.state === 'succeeded' || view.state === 'failed';

/**
 * The command once it has ended, from the part the server sends its actor; null while it runs or when no command is watched.
 * The part of any command is kept by its id, so an end that comes before the page knows the id still shows.
 * The one read is after a reconnect, which covers an end that came while the socket was down; a failed read waits for the next reconnect.
 */
export function useCommandOutcome(commandId: string | null): CommandView | null {
  const [ended, setEnded] = useState<Record<string, CommandView>>({});
  const keep = useCallback((view: CommandView) => setEnded((held) => ({ ...held, [view.commandId]: view })), []);

  useLiveMessage('command', (message) => {
    if ('view' in message.part && isEnded(message.part.view)) {
      keep(message.part.view);
    }
  });
  useOnReconnect(
    useCallback(() => {
      if (commandId === null) {
        return;
      }
      getCommand(commandId)
        .then((view) => {
          if (isEnded(view)) {
            keep(view);
          }
        })
        .catch(() => undefined);
    }, [commandId, keep]),
  );

  return commandId === null ? null : (ended[commandId] ?? null);
}
