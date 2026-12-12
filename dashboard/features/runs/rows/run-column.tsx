'use client';

import type { ReactElement } from 'react';
import { useEffect } from 'react';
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
  error: string | null;
  onRetry: () => void;
  selected: string;
  onOpen: (key: string) => void;
  onRemove: (run: RunSummary) => void;
}): ReactElement {
  const { showList } = useLiveActions();
  useEffect(() => showList('active', ''), [showList]);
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
