'use client';

import type { ReactElement } from 'react';
import type { RunSummary } from '@contract/api';
import { useActiveList } from '../../shell';
import { RunList } from '../run-list';

/** The run list on the left: the active runs only, from the live bridge's own active list, whatever view the page holds. */
export function RunColumn({
  now,
  error,
  onRetry,
  selected,
  onOpen,
  onRemove,
}: {
  now: number;
  error: string | null;
  onRetry: () => void;
  selected: string;
  onOpen: (key: string) => void;
  onRemove: (run: RunSummary) => void;
}): ReactElement {
  const { runs, counts, loaded } = useActiveList();
  return (
    <RunList
      runs={runs}
      counts={counts}
      selected={selected}
      now={now}
      loaded={loaded}
      error={error}
      onRetry={onRetry}
      onOpen={onOpen}
      onRemove={onRemove}
    />
  );
}
