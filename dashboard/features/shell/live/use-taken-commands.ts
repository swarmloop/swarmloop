'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CommandTaken, CommandView } from '@contract/commands/command';
import { useCommandViews } from './use-command-outcome';

/** A taken command still at work, with the settle its end calls. */
interface Pending {
  id: string;
  settle: (view: CommandView) => void;
}

/** The reason a person reads when a command ended without a value. */
function reasonOf(view: CommandView): Error {
  if (view.state === 'superseded') {
    return new Error('it was overtaken by a later command and not carried out');
  }
  return new Error(view.error?.message ?? 'the command failed');
}

/**
 * Watches the commands the server answered as taken. Each one settles when its own end arrives, in whatever order the ends
 * come: `ended` resolves with the value of a command that succeeded, and rejects with the reason of one that did not.
 */
export function useTakenCommands(): {
  ended: <T = unknown>(taken: CommandTaken) => Promise<T>;
} {
  const [pending, setPending] = useState<Pending[]>([]);
  const ids = useMemo(() => pending.map((item) => item.id), [pending]);
  const views = useCommandViews(ids);

  useEffect(() => {
    const done = pending.flatMap((item) => {
      const view = views.find((held) => held.commandId === item.id);
      return view ? [{ item, view }] : [];
    });
    if (done.length === 0) {
      return;
    }
    for (const { item, view } of done) {
      item.settle(view);
    }
    setPending((current) => current.filter((item) => !done.some((entry) => entry.item === item)));
  }, [pending, views]);

  const ended = useCallback(
    <T = unknown>(taken: CommandTaken): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const settle = (view: CommandView): void => {
          if (view.state === 'succeeded') {
            resolve(view.value as T);
          } else {
            reject(reasonOf(view));
          }
        };
        setPending((current) => [...current, { id: taken.commandId, settle }]);
      }),
    [],
  );

  return { ended };
}
