'use client';

import type { BacklogSummary } from '@contract/backlog/backlog';
import { listBacklogs } from '../../../lib/endpoints/backlog-endpoints';
import { applyToList } from './apply-backlog-part';
import { useAppliedQuery } from '../use-applied-query';

interface BacklogsState {
  backlogs: BacklogSummary[];
  loaded: boolean;
  error: string | null;
}

/** The backlogs, loaded once; each backlog event brings its summary and message time, and a reconnect loads them again. */
export function useBacklogs(): BacklogsState {
  const query = useAppliedQuery<BacklogSummary[]>({
    key: ['backlogs'],
    load: listBacklogs,
    apply: applyToList,
    heeds: () => true,
  });
  return {
    backlogs: query.data ?? [],
    loaded: query.data !== undefined,
    error: query.error ? query.error.message : null,
  };
}
