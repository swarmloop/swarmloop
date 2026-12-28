'use client';

import { useCallback, useEffect, useState } from 'react';
import type { StatsPage, StatsRows, StatsRowsQuery } from '@contract/views/stats';
import { getStatsRows } from '../../../lib/endpoints/endpoints';

/** The part of a rows query the page chooses; the range and the time zone come from the page. */
export interface RowsChoice {
  sort: StatsRowsQuery['sort'];
  order: StatsRowsQuery['order'];
  all: boolean;
  bucket?: string;
  unit?: 'tasks' | 'epics';
}

export interface RowsState {
  /** The rows to show, or null while they are read. */
  rows: StatsRows | null;
  /** Why the rows could not be read; null while they can. */
  failed: string | null;
  /** Reads the rows again after a failure. */
  retry: () => void;
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : 'The rows could not be read.';
}

/**
 * The rows of All runs. The watched page holds the first ten rows by cost, so the default choice shows them with no
 * read; any other choice reads GET /stats/runs, again whenever the page or the choice changes. A stale answer is dropped.
 */
export function useRows(page: StatsPage | null, tz: number, choice: RowsChoice): RowsState {
  const { sort, order, all, bucket, unit } = choice;
  const firstTen = sort === 'cost' && order === 'desc' && !all && bucket === undefined;
  const range = page?.range ?? null;
  const key = JSON.stringify([range, tz, sort, order, all, bucket ?? null, unit ?? null]);
  const [reads, setReads] = useState(0);
  const [answer, setAnswer] = useState<{ key: string; rows: StatsRows } | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);

  useEffect(() => {
    if (firstTen || range === null) return;
    let stale = false;
    getStatsRows({ range, tz, sort, order, all, bucket, unit })
      .then((rows) => {
        if (!stale) {
          setAnswer({ key, rows });
          setFailure(null);
        }
      })
      .catch((cause: unknown) => {
        if (!stale) setFailure({ key, message: messageOf(cause) });
      });
    return () => {
      stale = true;
    };
  }, [page, range, tz, key, reads, firstTen, sort, order, all, bucket, unit]);

  const retry = useCallback(() => {
    setFailure(null);
    setReads((count) => count + 1);
  }, []);

  if (firstTen) return { rows: page?.rows ?? null, failed: null, retry };
  return {
    rows: answer?.key === key ? answer.rows : null,
    failed: failure?.key === key ? failure.message : null,
    retry,
  };
}
