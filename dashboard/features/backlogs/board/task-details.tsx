import { useState, type ReactElement } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import type { BacklogView } from '@contract/backlog/backlog';
import { useTaskDescription } from '../data/use-task-description';
import { MarkdownBody } from '../../../components/ui/markdown-body';
import { TaskEditorForm } from '../task-editing/task-editor-form';
import { TaskFiles } from '../task-editing/task-files';
import type { Task } from '../drag/milestone-groups';
import { SubtaskRows } from './subtask-rows';

/** How many lines of a task's description show before `Show all`. */
const SHOWN_LINES = 12;

interface TaskDetailsProps {
  view: BacklogView;
  task: Task;
  owner: boolean;
  onView: (view: BacklogView) => void;
  /** Closes the details. */
  onDone: () => void;
}

/** What a task that has not split opens to: its description, its note and files, and for its owner the editor while it has no run. */
function TaskDetails({ view, task, owner, onView, onDone }: TaskDetailsProps): ReactElement {
  const [all, setAll] = useState(false);
  const detail = useTaskDescription(view.name, task);
  if (detail === null) return <Box sx={{ pl: 7, py: 1 }} aria-busy="true" />;
  const lines = detail.description.split('\n');
  const long = lines.length > SHOWN_LINES;
  return (
    <Box sx={{ display: 'grid', gap: 1, minWidth: 0, pl: 7, pr: 1, py: 1, overflowWrap: 'anywhere' }}>
      <MarkdownBody text={all || !long ? detail.description : lines.slice(0, SHOWN_LINES).join('\n')} />
      {long && !all ? (
        <Box>
          <Button size="small" onClick={() => setAll(true)}>
            Show all
          </Button>
        </Box>
      ) : null}
      {owner && task.runKey === null ? (
        <TaskEditorForm
          view={view}
          task={task}
          detail={detail}
          milestone={task.milestone}
          onView={onView}
          onDone={onDone}
        />
      ) : null}
    </Box>
  );
}

/** What a task says about itself whether or not it is open: what it waits for, and its files. */
export function TaskNotes({ view, task, owner, onView }: Omit<TaskDetailsProps, 'onDone'>): ReactElement {
  return (
    <Box sx={{ minWidth: 0, pl: 7, overflowWrap: 'anywhere' }}>
      {task.note !== '' ? (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
          {task.note}
        </Typography>
      ) : null}
      <TaskFiles view={view} task={task} owner={owner} onView={onView} />
    </Box>
  );
}

/** Whether a task has split: its run has subtasks. */
function hasSubtasks(task: Task): boolean {
  return Object.values(task.subtaskCounts).some((count) => count > 0);
}

/** What a task opens to: its subtasks when it has split, its description and editor when it has not. */
export function TaskExpansion(props: TaskDetailsProps): ReactElement {
  return hasSubtasks(props.task) ? (
    <SubtaskRows name={props.view.name} task={props.task} />
  ) : (
    <TaskDetails {...props} />
  );
}
