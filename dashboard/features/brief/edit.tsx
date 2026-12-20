'use client';

import { useRef, type ReactElement } from 'react';
import type { BacklogView } from '@contract/backlog/backlog';
import { TaskEditorForm, useTaskDescription } from '../backlogs';

/** The brief of a planned run as the task editor, in place; `onDone` says whether the task was saved. */
export function BriefEdit({
  view,
  slug,
  onView,
  onDone,
}: {
  view: BacklogView;
  slug: string;
  onView: (view: BacklogView) => void;
  onDone: (saved: boolean) => void;
}): ReactElement | null {
  const saved = useRef(false);
  const task = view.tasks.find((item) => item.slug === slug);
  const detail = useTaskDescription(view.name, task);
  if (!task || !detail) {
    return null;
  }
  return (
    <TaskEditorForm
      view={view}
      task={task}
      detail={detail}
      milestone={task.milestone}
      onView={(next) => {
        saved.current = true;
        onView(next);
      }}
      onUnchanged={() => onDone(false)}
      onDone={() => onDone(saved.current)}
    />
  );
}
