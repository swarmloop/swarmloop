'use client';

import { useQuery } from '@tanstack/react-query';
import type { BacklogSubtaskView } from '@contract/backlog/backlog';
import { getBacklogSubtasks } from '../../../lib/endpoints/backlog-endpoints';

/** The subtask lines of an epic task, read when it opens and current on each open. */
export function useSubtaskLines(name: string, slug: string): BacklogSubtaskView[] | null {
  const query = useQuery({
    queryKey: ['backlog-subtasks', name, slug],
    queryFn: () => getBacklogSubtasks(name, slug),
    refetchOnMount: 'always',
  });
  return query.data ?? null;
}
