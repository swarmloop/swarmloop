import { useState, type ReactElement } from 'react';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import type { BacklogView } from '@contract/backlog/backlog';
import { useTaskDescription } from '../data/use-task-description';
import { TaskEditorForm } from './task-editor-form';

type Task = BacklogView['tasks'][number];

/** The editor in a dialog: Edit (a task is given) and + Task (only a preset milestone). */
export function TaskEditorDialog({
  view,
  task,
  milestone,
  owner,
  onView,
  onClose,
}: {
  view: BacklogView;
  task?: Task;
  milestone: number | null;
  owner?: boolean;
  onView: (view: BacklogView) => void;
  onClose: () => void;
}): ReactElement {
  const detail = useTaskDescription(view.name, task);
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm" aria-labelledby="task-editor-title">
      <DialogTitle id="task-editor-title">{task ? 'Edit task' : 'New task'}</DialogTitle>
      <DialogContent sx={{ pt: 1 }}>
        {task && detail === null ? null : (
          <TaskEditorForm
            view={view}
            task={task}
            detail={detail ?? undefined}
            milestone={milestone}
            owner={owner}
            onView={onView}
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
  onView,
}: {
  view: BacklogView;
  milestone: number | null;
  onView: (view: BacklogView) => void;
}): ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="small" onClick={() => setOpen(true)}>
        + Task
      </Button>
      {open ? (
        <TaskEditorDialog view={view} milestone={milestone} onView={onView} onClose={() => setOpen(false)} />
      ) : null}
    </>
  );
}
