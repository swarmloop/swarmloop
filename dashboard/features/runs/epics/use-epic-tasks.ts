'use client';

import { useEffect } from 'react';
import type { RunSummary } from '@contract/api';
import type { RunsQuery } from '@contract/views/run-list';
import { listRuns } from '../../../lib/endpoints/endpoints';
import { useLiveActions, useLiveWatch } from '../../shell';

/**
 * Keeps an epic's subtask rows in the held lists while its group is open: it watches the epic's own view, so its parts
 * keep the rows current, and reads the view once when the group opens and the lists hold none of its rows.
 * A failed read leaves the group without rows; the epic's whole view arrives from the socket.
 */
export function useEpicTasks(epic: RunSummary, open: boolean, held: boolean): void {
  const { readMark, setPage } = useLiveActions();
  const view: RunsQuery = { part: 'all', q: '', parent: epic.key };
  useLiveWatch('runs', open ? view : null);
  useEffect(() => {
    if (!open || held) {
      return;
    }
    let current = true;
    const mark = readMark(view);
    listRuns(view)
      .then((page) => {
        if (current) {
          setPage(page, view, mark);
        }
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
    // The view is the epic's key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, held, epic.key, readMark, setPage]);
}
