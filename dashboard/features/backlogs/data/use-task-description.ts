'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { BacklogTaskDetail } from '@contract/backlog/backlog';
import { getBacklogTask } from '../../../lib/endpoints/backlog-endpoints';

/** What an opened task adds to its row: its description and revision. Read once per revision of the task and only for a task given; the last one stays shown while a new revision is read. */
export function useTaskDescription(
  name: string,
  task: { slug: string; revision: number } | undefined,
): BacklogTaskDetail | null {
  const query = useQuery({
    queryKey: ['backlog-task', name, task?.slug, task?.revision],
    queryFn: () => getBacklogTask(name, (task as { slug: string }).slug),
    enabled: task !== undefined,
    placeholderData: keepPreviousData,
  });
  return query.data ?? null;
}
