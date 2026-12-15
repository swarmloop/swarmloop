'use client';

import type { BacklogSubtaskView } from '@contract/backlog/backlog';
import { applyListPart } from '@contract/views/live-parts';
import { getBacklogSubtasks } from '../../../lib/endpoints/backlog-endpoints';
import { useAppliedQuery } from '../use-applied-query';

/** The subtask lines of an epic task, read when it opens; an event applies the changed lines it carries for this task. */
export function useSubtaskLines(name: string, slug: string): BacklogSubtaskView[] | null {
  const query = useAppliedQuery<BacklogSubtaskView[]>({
    key: ['backlog-subtasks', name, slug],
    load: () => getBacklogSubtasks(name, slug),
    apply: (held, { items }) => {
      const part = items?.subtasks[slug];
      return (part && applyListPart(held, part, (line) => line.runKey)) || held;
    },
    heeds: (entry) => entry.backlog === name,
  });
  return query.data ?? null;
}
