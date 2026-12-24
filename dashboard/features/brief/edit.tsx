'use client';

import { useRef, type ReactElement } from 'react';
import type { BacklogView } from '@contract/backlog/backlog';
import type { BacklogItemsPart } from '@contract/backlog/chat';
import { TaskEditorForm, useTaskDetail, useTaskNames } from '../backlogs';

/** The brief of a planned run as the task editor, in place; `onDone` says whether the task was saved. */
export function BriefEdit({
  view,
  slug,
  onItems,
  onDone,
}: {
  view: BacklogView;
  slug: string;
  onItems: (items: BacklogItemsPart) => void;
  onDone: (saved: boolean) => void;
}): ReactElement | null {
  const saved = useRef(false);
  // The task sits in any milestone, so it is read through its own read; the other tasks come by name.
  const detail = useTaskDetail(view.name, slug);
  const names = useTaskNames(view.name, true);
  if (!detail || !names) {
    return null;
  }
  const { task } = detail;
  return (
    <TaskEditorForm
      view={view}
      task={task}
      detail={detail}
      names={names}
      milestone={task.milestone}
      onItems={(next) => {
        saved.current = true;
        onItems(next);
      }}
      onUnchanged={() => onDone(false)}
      onDone={() => onDone(saved.current)}
    />
  );
}
