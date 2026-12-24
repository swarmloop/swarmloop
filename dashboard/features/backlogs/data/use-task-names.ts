'use client';

import { useQuery } from '@tanstack/react-query';
import type { BacklogTaskName } from '@contract/backlog/backlog';
import { getBacklogTaskNames } from '../../../lib/endpoints/backlog-endpoints';

/** The name, milestone and status of every task of a backlog, read once when asked (the task editor opening); null until read. */
export function useTaskNames(name: string, enabled: boolean): BacklogTaskName[] | null {
  const query = useQuery({
    queryKey: ['backlog-task-names', name],
    queryFn: () => getBacklogTaskNames(name),
    enabled,
    staleTime: Infinity,
    gcTime: 0,
  });
  return query.data ?? null;
}
