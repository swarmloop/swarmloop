'use client';

import { useEffect } from 'react';
import type { RunSummary } from '@contract/api';
import { listRuns } from '../../../lib/endpoints/endpoints';
import { useLiveActions } from '../../shell';

/** The held rows with the subtask rows of one epic replaced by those just read. */
function withSubtasks(held: RunSummary[], epic: string, subtasks: RunSummary[]): RunSummary[] {
  return [...held.filter((run) => run.parentKey !== epic), ...subtasks];
}

/**
 * Reads an epic's subtask rows into the held list when its group is open and the list holds none of them: when it
 * opens, also by itself, when a new page dropped them, and when the epic's counts moved while it held none.
 * A failed read leaves the group without rows; the next change of the epic reads again.
 */
export function useEpicTasks(epic: RunSummary, open: boolean, held: boolean): void {
  const { setRuns } = useLiveActions();
  const counts = JSON.stringify(epic.taskCounts);
  useEffect(() => {
    if (!open || held) {
      return;
    }
    let current = true;
    listRuns({ part: 'all', q: '', parent: epic.key })
      .then((page) => {
        if (current) {
          setRuns((rows) => withSubtasks(rows, epic.key, page.runs));
        }
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [open, held, epic.key, counts, setRuns]);
}
