'use client';

import { useViewUrl } from '../../lib/view-url';
import { showQuery } from './run-filter';
import { useRunHandover } from './use-run-handover';

/**
 * Hands the page over to the next active run when the open run finishes. It draws nothing and is mounted whatever
 * the layout, since the run list may be out of the page (a closed drawer on a narrow screen).
 * `onOpen` is the one function a click on the list opens a run with; `search` keeps `?show=` and `?filter=`.
 */
export function RunHandover({
  selected,
  onOpen,
}: {
  selected: string;
  onOpen: (key: string, search: string) => void;
}): null {
  const { words } = useViewUrl();
  useRunHandover({ selected, q: words.get('filter') ?? '', open: (key) => onOpen(key, showQuery(words)) });
  return null;
}
