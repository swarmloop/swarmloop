'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { BacklogTaskDetail } from '@contract/backlog/backlog';
import { getBacklogTask } from '../../../lib/endpoints/backlog-endpoints';
import { useBacklogEvents } from '../../shell';

/**
 * What an opened task has that the board's row does not: its description and files, with its row, read by the task's
 * own request and only for a task given. A live part that carries the task's row lays the row and its description over
 * what is held; a change of its revision reads the task again, since the files do not come with a part.
 */
export function useTaskDetail(name: string, slug: string | undefined): BacklogTaskDetail | null {
  const client = useQueryClient();
  const key = ['backlog-task', name, slug];
  const query = useQuery({
    queryKey: key,
    queryFn: () => getBacklogTask(name, slug as string),
    enabled: slug !== undefined,
    staleTime: Infinity,
    // What is held is current only while a component listens for the task's parts.
    gcTime: 0,
  });
  useBacklogEvents((entry) => {
    if (slug === undefined || entry.backlog !== name || !entry.items) return;
    const row = entry.items.tasks.changed.find((item) => item.slug === slug);
    const held = client.getQueryData<BacklogTaskDetail>(key);
    if (row === undefined || held === undefined) return;
    const description = entry.items.descriptions.find((item) => item.slug === slug)?.description;
    client.setQueryData<BacklogTaskDetail>(key, {
      ...held,
      task: row,
      description: description ?? held.description,
      revision: row.revision,
    });
    if (row.revision !== held.revision) void client.invalidateQueries({ queryKey: key });
  });
  return query.data ?? null;
}
