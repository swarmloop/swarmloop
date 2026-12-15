'use client';

import { useRef } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import type { BacklogTaskDetail } from '@contract/backlog/backlog';
import { getBacklogTask } from '../../../lib/endpoints/backlog-endpoints';
import { useBacklogEvents } from '../../shell';

/**
 * What an opened task adds to its row: its description and revision. Read once per revision of the task and only for a
 * task given; the last one stays shown while a new revision is read. An event that carries the task's row or its
 * description gives the new revision its text, so a change that left the description alone reads nothing.
 */
export function useTaskDescription(
  name: string,
  task: { slug: string; revision: number } | undefined,
): BacklogTaskDetail | null {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ['backlog-task', name, task?.slug, task?.revision],
    queryFn: () => getBacklogTask(name, (task as { slug: string }).slug),
    enabled: task !== undefined,
    // A revision's text never changes, so what an event stored for it is not read again.
    staleTime: Infinity,
    placeholderData: keepPreviousData,
  });
  const shown = useRef<BacklogTaskDetail | null>(null);
  shown.current = query.data ?? null;
  useBacklogEvents((entry) => {
    if (task === undefined || entry.backlog !== name || !entry.items) return;
    const row = entry.items.tasks.changed.find((item) => item.slug === task.slug);
    const detail = entry.items.descriptions.find((item) => item.slug === task.slug);
    const revision = row?.revision ?? detail?.revision;
    const description = detail?.description ?? shown.current?.description;
    if (revision === undefined || description === undefined) return;
    client.setQueryData<BacklogTaskDetail>(['backlog-task', name, task.slug, revision], {
      slug: task.slug,
      revision,
      description,
    });
  });
  return query.data ?? null;
}
