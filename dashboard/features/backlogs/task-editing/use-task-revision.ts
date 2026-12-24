import { useRef, useState } from 'react';
import type { BacklogTaskDetail, BacklogView } from '@contract/backlog/backlog';
import type { BacklogItemsPart } from '@contract/backlog/chat';
import type { ChangeTaskBody } from '@contract/commands/backlog-actions';
import { changeBacklogTask } from '../../../lib/endpoints/backlog-endpoints';

/**
 * The one revision a task dialog changes the task from. It starts at the revision of the `detail` the dialog opened
 * with; every change the dialog writes (a file save or Save) sends it as expectedRevision and, once the server took
 * it, moves it to the next one, as the server does. A change by someone else leaves the dialog behind, so its next write is refused.
 */
export function useTaskRevision(
  backlog: string,
  opened: BacklogView['tasks'][number] | undefined,
  detail: BacklogTaskDetail | undefined,
  onItems: (items: BacklogItemsPart) => void,
): { writing: boolean; change: (body: Omit<ChangeTaskBody, 'expectedRevision'>) => Promise<void> } {
  // A ref, so that a write that starts right after another one sends the moved revision without waiting for a render.
  const current = useRef(detail?.revision ?? 0);
  const [writing, setWriting] = useState(false);

  const change = async (body: Omit<ChangeTaskBody, 'expectedRevision'>): Promise<void> => {
    setWriting(true);
    try {
      const view = await changeBacklogTask(backlog, opened?.slug ?? '', { ...body, expectedRevision: current.current });
      current.current += 1;
      // The page takes the new task before `writing` clears, so a save that waited on it reads the task as it is now.
      onItems(view);
    } finally {
      setWriting(false);
    }
  };

  return { writing, change };
}
