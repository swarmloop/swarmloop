'use client';

import { useRunHandover } from './use-run-handover';

/**
 * Moves the page on when the open run leaves the active runs: to the first run of the left list, else to the Overview of
 * its backlog. It draws nothing and is mounted whatever the layout, since the run list may be out of the page (a closed
 * drawer on a narrow screen). `onOpen` is the one function a click on the list opens a run with.
 */
export function RunHandover({ selected, onOpen }: { selected: string; onOpen: (key: string) => void }): null {
  useRunHandover({ selected, open: onOpen });
  return null;
}
