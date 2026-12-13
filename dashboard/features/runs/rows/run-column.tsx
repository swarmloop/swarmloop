'use client';

import type { ReactElement } from 'react';
import { useLayoutEffect } from 'react';
import type { RunSummary } from '@contract/api';
import type { PartCounts } from '@contract/views/run-list';
import { useLiveActions } from '../../shell';
import { RunList } from '../run-list';

/** The run list on the left: the active runs only. */
export function RunColumn({
  runs,
  counts,
  now,
  loaded,
  listing,
  error,
  onRetry,
  selected,
  onOpen,
  onRemove,
}: {
  runs: RunSummary[];
  counts: PartCounts;
  now: number;
  loaded: boolean;
  /** True while the list held is not the column's own active list yet, so its rows and counts are another view's. */
  listing: boolean;
  error: string | null;
  onRetry: () => void;
  selected: string;
  onOpen: (key: string) => void;
  onRemove: (run: RunSummary) => void;
}): ReactElement {
  const { showList } = useLiveActions();
  // Before the first paint, so a view the Runs page held is never drawn in the column.
  useLayoutEffect(() => showList('active', ''), [showList]);
  return (
    <RunList
      runs={runs}
      counts={counts}
      selected={selected}
      now={now}
      loaded={loaded && !listing}
      error={error}
      onRetry={onRetry}
      onOpen={onOpen}
      onRemove={onRemove}
    />
  );
}
