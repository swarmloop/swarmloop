'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { BacklogSubtaskView } from '@contract/backlog/backlog';
import { getBacklogSubtasks } from '../../../lib/endpoints/backlog-endpoints';
import { useBacklogEvents } from '../../shell';

/** The subtask lines of an epic task, read when it opens and again when an event carries the epic's task row: a subtask of it changed. */
export function useSubtaskLines(name: string, slug: string): BacklogSubtaskView[] | null {
  const client = useQueryClient();
  const key = ['backlog-subtasks', name, slug];
  const query = useQuery({
    queryKey: key,
    queryFn: () => getBacklogSubtasks(name, slug),
    refetchOnMount: 'always',
  });
  useBacklogEvents((entry) => {
    if (entry.backlog === name && entry.items?.tasks.some((row) => row.slug === slug)) {
      void client.invalidateQueries({ queryKey: key });
    }
  });
  return query.data ?? null;
}
