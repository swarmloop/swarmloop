import type { ReactElement } from 'react';
import type { Route } from 'next';
import Link from 'next/link';
import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import Typography from '@mui/material/Typography';
import type { BacklogView } from '@contract/backlog/backlog';
import { DisclosureIcon } from '../../../components/ui/disclosure-icon';
import { DragHandle } from '../drag/row-handle';
import type { DragTarget } from '../drag/use-row-drag';
import { TaskMenu } from '../panel/task-menu';
import { MergeCell } from '../tasks/merge-button';
import type { Task } from '../drag/milestone-groups';
import { useOpenTask } from '../use-open-task';
import { DependsChips } from './depends-chips';
import { TaskExpansion, TaskNotes } from './task-details';
import {
  CostCell,
  CoversCell,
  isRunning,
  ROW_COLUMNS,
  ROW_GAP,
  ROW_PADDING,
  runProgress,
  StateCell,
  taskWord,
  TaskLinks,
  TimeCell,
} from './task-cells';

/** What a task row and a task card are given. */
export interface TaskItemProps {
  view: BacklogView;
  task: Task;
  /** The task's place in its drag group. */
  place: DragTarget & { count: number };
  owner: boolean;
  onView: (view: BacklogView) => void;
  onDrop: (id: string, target: DragTarget) => void;
}

/** The chevron that opens a task to its subtasks or its description. */
export function TaskChevron({
  task,
  open,
  onToggle,
}: {
  task: Task;
  open: boolean;
  onToggle: () => void;
}): ReactElement {
  return (
    <IconButton
      size="small"
      aria-label={`${open ? 'Hide' : 'Show'} details of ${task.title}`}
      aria-expanded={open}
      onClick={onToggle}
      sx={{ width: 40, height: 40 }}
    >
      <DisclosureIcon open={open} />
    </IconButton>
  );
}

/** The drag handle of a task, only while it has no run; an empty cell otherwise, so the columns keep their places. */
export function TaskHandle({ task, place, onDrop }: Pick<TaskItemProps, 'task' | 'place' | 'onDrop'>): ReactElement {
  return task.runKey === null ? <DragHandle label={task.title} id={task.slug} at={place} onDrop={onDrop} /> : <Box />;
}

/** The title of a task as a link to its run. */
export function TaskTitle({ task }: { task: Task }): ReactElement {
  return (
    <Box
      component={Link}
      href={`/runs/${task.key}` as Route}
      sx={{ color: 'inherit', fontSize: 14, textDecoration: 'none', overflowWrap: 'anywhere', minWidth: 0 }}
    >
      {task.title}
    </Box>
  );
}

/** One backlog task as a row of the board's table; a chevron opens its subtasks or its description and editor. */
export function TaskRow(props: TaskItemProps): ReactElement {
  const { view, task, place, owner, onView, onDrop } = props;
  const { open: openSlug, toggle } = useOpenTask(view.name);
  const open = openSlug === task.slug;
  const running = isRunning(task);
  return (
    <Box
      component="li"
      data-drag-group={place.group}
      data-drag-index={place.index}
      sx={{ listStyle: 'none', minWidth: 0, borderTop: 1, borderColor: 'divider' }}
    >
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: ROW_COLUMNS,
          alignItems: 'center',
          columnGap: `${ROW_GAP}px`,
          px: `${ROW_PADDING}px`,
          py: 0.5,
          minWidth: 0,
        }}
      >
        <TaskHandle task={task} place={place} onDrop={onDrop} />
        <Typography variant="caption" color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums' }}>
          {place.index + 1}
        </Typography>
        <Typography variant="caption" sx={{ overflowWrap: 'anywhere' }}>
          {task.slug}
        </Typography>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0 }}>
          <TaskChevron task={task} open={open} onToggle={() => toggle(task.slug)} />
          <TaskTitle task={task} />
        </Box>
        <StateCell
          word={taskWord(task)}
          step={task.step}
          progress={running ? runProgress(task.elapsedMs, task.etaMs) : undefined}
        />
        <DependsChips depends={task.depends} tasks={view.tasks} />
        <CoversCell covers={task.covers} />
        <CostCell usd={task.usd} />
        <TimeCell elapsedMs={task.elapsedMs} etaMs={task.etaMs} running={running} />
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.5, minWidth: 0 }}>
          <TaskLinks task={task} />
          {owner && task.waitsForOk ? <MergeCell view={view} task={task} onView={onView} /> : null}
          <TaskMenu view={view} task={task} owner={owner} onView={onView} />
        </Box>
      </Box>
      <TaskNotes view={view} task={task} owner={owner} onView={onView} />
      {open ? (
        <TaskExpansion view={view} task={task} owner={owner} onView={onView} onDone={() => toggle(task.slug)} />
      ) : null}
    </Box>
  );
}
