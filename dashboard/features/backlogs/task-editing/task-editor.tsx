import { useState, type ReactElement } from 'react';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import type { BacklogView } from '@contract/backlog/backlog';
import type { BacklogItemsPart } from '@contract/backlog/chat';
import { useTaskDetail } from '../data/use-task-detail';
import { useTaskNames } from '../data/use-task-names';
import { TaskEditorForm } from './task-editor-form';

type Task = BacklogView['tasks'][number];

/** The editor in a dialog: Edit (a task is given) and + Task (only a preset milestone). */
export function TaskEditorDialog({
  view,
  task,
  milestone,
  owner,
  onItems,
  onClose,
}: {
  view: BacklogView;
  task?: Task;
  milestone: number | null;
  owner?: boolean;
  onItems: (items: BacklogItemsPart) => void;
  onClose: () => void;
}): ReactElement {
  // The editor reads the task's files and every task's name when it opens, as the board's rows hold neither.
  const detail = useTaskDetail(view.name, task?.slug);
  const names = useTaskNames(view.name, true);
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm" aria-labelledby="task-editor-title">
      <DialogTitle id="task-editor-title">{task ? 'Edit task' : 'New task'}</DialogTitle>
      <DialogContent sx={{ pt: 1 }}>
        {names === null || (task && detail === null) ? null : (
          <TaskEditorForm
            view={view}
            task={task}
            detail={detail ?? undefined}
            names={names}
            milestone={milestone}
            owner={owner}
            onItems={onItems}
            onDone={onClose}
            onUnchanged={onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

/** The + Task button: opens the editor with the milestone preset. */
export function AddTaskButton({
  view,
  milestone,
  onItems,
}: {
  view: BacklogView;
  milestone: number | null;
  onItems: (items: BacklogItemsPart) => void;
}): ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="small" onClick={() => setOpen(true)}>
        + Task
      </Button>
      {open ? (
        <TaskEditorDialog view={view} milestone={milestone} onItems={onItems} onClose={() => setOpen(false)} />
      ) : null}
    </>
  );
}
