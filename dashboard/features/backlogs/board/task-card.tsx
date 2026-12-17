import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { useOpenTask } from '../use-open-task';
import { DependsChips } from './depends-chips';
import { CostCell, isRunning, runProgress, StateCell, taskWord, TaskLinks, TimeCell } from './task-cells';
import { TaskExpansion, TaskNotes } from './task-details';
import { TaskChevron, TaskHandle, TaskTitle, type TaskItemProps } from './task-row';
import { TaskMenu } from '../panel/task-menu';
import { MergeCell } from '../tasks/merge-button';

/** One backlog task as a two-line card for a phone: id, title and state; then depends, cost and time. */
export function TaskCard(props: TaskItemProps): ReactElement {
  const { view, task, place, owner, onView, onDrop } = props;
  const { open: openSlug, toggle } = useOpenTask(view.name);
  const open = openSlug === task.slug;
  const running = isRunning(task);
  return (
    <Box
      component="li"
      data-drag-group={place.group}
      data-drag-index={place.index}
      sx={{ listStyle: 'none', minWidth: 0, borderTop: 1, borderColor: 'divider', px: 0.5, py: 0.5 }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0 }}>
        <TaskHandle task={task} place={place} onDrop={onDrop} />
        <Typography variant="caption" sx={{ flexShrink: 0 }}>
          {task.slug}
        </Typography>
        <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
          <TaskTitle task={task} />
        </Box>
        <StateCell
          word={taskWord(task)}
          step={task.step}
          progress={running ? runProgress(task.elapsedMs, task.etaMs) : undefined}
        />
      </Box>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, pl: 5.5, minWidth: 0 }}>
        <DependsChips depends={task.depends} tasks={view.tasks} />
        <CostCell usd={task.usd} />
        <TimeCell elapsedMs={task.elapsedMs} etaMs={task.etaMs} running={running} />
        <Box sx={{ ml: 'auto', display: 'flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap' }}>
          <TaskLinks task={task} />
          {owner && task.waitsForOk ? <MergeCell view={view} task={task} onView={onView} /> : null}
          <TaskChevron task={task} open={open} onToggle={() => toggle(task.slug)} />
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
