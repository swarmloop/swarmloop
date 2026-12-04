'use client';

import type { ReactElement } from 'react';
import { useEffect, useState } from 'react';
import type { RunSummary } from '@contract/api';
import { parsePart } from '@contract/views/run-list';
import type { Part, PartCounts } from '@contract/views/run-list';
import { useViewUrl } from '../../../lib/view-url';
import { useLiveActions } from '../../shell';
import { showQuery } from '../run-filter';
import { RunList } from '../run-list';
import { ShowControl } from './show-control';

/** The run list with its search box and its Active / Done / All control; the part lives in `?show=`. */
export function RunColumn({
  runs,
  counts,
  otherMatches,
  next,
  onLoadMore,
  listing,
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
  otherMatches: number;
  next: string | null;
  onLoadMore: () => void;
  /** True while the list of a newly chosen part has not arrived. */
  listing: boolean;
  now: number;
  loaded: boolean;
  error: string | null;
  onRetry: () => void;
  selected: string;
  /** `search` is the query that keeps the chosen part: `?show=done`, or empty. */
  onOpen: (key: string, search: string) => void;
  onRemove: (run: RunSummary, search: string) => void;
}): ReactElement {
  const { words, go } = useViewUrl();
  const filter = words.get('filter') ?? '';
  const [query, setQuery] = useState(filter);
  useEffect(() => setQuery(filter), [filter]);
  const part = parsePart(words.get('show'));
  const search = showQuery(words);
  const { showList } = useLiveActions();
  useEffect(() => showList(part, query), [showList, part, query]);

  function onPart(chosen: Part): void {
    go({ words: { show: chosen } });
  }

  function commit(): void {
    go({ words: { filter: query.trim() === '' ? null : query } });
  }

  return (
    <RunList
      query={query}
      onQuery={setQuery}
      onCommit={commit}
      visible={runs}
      part={part}
      otherMatches={otherMatches}
      total={counts.all + counts.planned}
      next={next}
      onLoadMore={onLoadMore}
      onPart={onPart}
      control={<ShowControl part={part} counts={loaded ? counts : null} onPart={onPart} />}
      selected={selected}
      now={now}
      loaded={loaded && !listing}
      error={error}
      onRetry={onRetry}
      onOpen={(key) => onOpen(key, search)}
      onRemove={(run) => onRemove(run, search)}
    />
  );
}
