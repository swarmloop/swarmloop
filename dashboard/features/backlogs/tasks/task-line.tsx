import { useState, type ReactElement } from 'react';
import type { Route } from 'next';
import Link from 'next/link';
import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import Typography from '@mui/material/Typography';
import type { BacklogView } from '@contract/backlog/backlog';
import { settled } from '@contract/steps/subtask';
import { DisclosureIcon } from '../../../components/ui/disclosure-icon';
import { NotStartedIcon } from '../../../components/ui/status/not-started-icon';
import { StepBar } from '../../../components/ui/progress/step-bar';
import { hoursMinutes, money } from '../../../lib/format/format';
import { phaseOf } from '../../run';
import { RunStateIcon } from '../../../components/ui/status/state-icon';
import { taskWord } from './task-word';
import { DragHandle } from '../drag/row-handle';
import type { DragTarget } from '../drag/use-row-drag';
import type { Task } from '../drag/milestone-groups';
import { TaskMenu } from '../panel/task-menu';
import { EpicBar, EpicCount, EpicSubtasks } from './epic-lines';
import { MergeCell } from './merge-button';
import { RunNowButton } from './run-now-button';

const ABOVE_LINK = { position: 'relative', zIndex: 1 } as const;

export interface TaskLineProps {
  view: BacklogView;
  task: Task;
  owner: boolean;
  onView: (view: BacklogView) => void;
  /** The task's place in its whole milestone group; given to the Up next rows, which can be dragged. */
  place?: DragTarget & { count: number };
  onDrop?: (id: string, target: DragTarget) => void;
}

/** The slug of the first task this one depends on that is not merged or skipped yet. */
function waitsFor(view: BacklogView, task: Task): string | null {
  const slug = task.depends.find((depended) => {
    const found = view.tasks.find((item) => item.slug === depended);
    return found !== undefined && !settled(found);
  });
  return slug ?? null;
}

function Toggle({ task, open, onToggle }: { task: Task; open: boolean; onToggle: () => void }): ReactElement {
  if (task.subtaskCounts === null) {
    return <Box data-testid="toggle-cell" sx={{ width: 40, height: 24, flexShrink: 0 }} />;
  }
  return (
    <IconButton
      size="small"
      aria-label={`${open ? 'Hide' : 'Show'} subtasks of ${task.title}`}
      aria-expanded={open}
      onClick={onToggle}
      sx={{ ...ABOVE_LINK, width: 40, height: 32, flexShrink: 0 }}
    >
      <DisclosureIcon open={open} />
    </IconButton>
  );
}

/** The first line of a row: the title as the link to the run, the slug and the epic's count. */
function TitleLine({ task }: { task: Task }): ReactElement {
  return (
    <Box
      sx={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'baseline',
        columnGap: 1,
        minWidth: 0,
        minHeight: 24,
      }}
    >
      <Box
        component={Link}
        href={`/runs/${task.key}` as Route}
        sx={{
          color: 'inherit',
          fontSize: 14,
          textDecoration: 'none',
          overflowWrap: 'anywhere',
          minWidth: 0,
          '&::after': { content: '""', position: 'absolute', inset: 0 },
        }}
      >
        {task.title}
      </Box>
      <Typography component="span" variant="caption" color="text.secondary" sx={{ fontFamily: 'var(--font-mono)' }}>
        {task.slug}
      </Typography>
      <EpicCount task={task} />
    </Box>
  );
}

/** The state icon of a row: a hollow circle while the task has not started, else the icon of its state, a skipped task with no run included. */
function RowIcon({ task }: { task: Task }): ReactElement {
  const word = taskWord(task);
  if (task.runKey !== null || settled(task)) {
    return <RunStateIcon view={word} size={16} />;
  }
  return <NotStartedIcon titleAccess={word.word} sx={{ fontSize: 16, color: 'text.secondary', flexShrink: 0 }} />;
}

const FIGURE = { fontFamily: 'var(--font-mono)', textAlign: 'right', whiteSpace: 'nowrap' } as const;

/** The right of a row's first line: what an Up next row waits for or Run now, Merge, then the time and the money in their columns. */
function Aside({ view, task, owner, onView, place }: TaskLineProps): ReactElement {
  const upNext = place !== undefined && task.runKey === null;
  const waitsSlug = upNext ? waitsFor(view, task) : null;
  return (
    <Box
      sx={{
        ...ABOVE_LINK,
        display: 'flex',
        alignItems: 'center',
        justifyContent: { xs: 'flex-start', md: 'flex-end' },
        flexWrap: 'wrap',
        columnGap: 2,
        minHeight: { md: 24 },
      }}
    >
      {waitsSlug !== null ? (
        <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>
          {`waits for ${waitsSlug}`}
        </Typography>
      ) : null}
      {upNext && waitsSlug === null && owner ? <RunNowButton view={view} slug={task.slug} onView={onView} /> : null}
      {owner && task.waitsForOk ? <MergeCell view={view} task={task} onView={onView} /> : null}
      {task.elapsedMs > 0 ? (
        <Typography component="span" variant="caption" sx={{ ...FIGURE, minWidth: { md: 72 } }}>
          {hoursMinutes(task.elapsedMs)}
        </Typography>
      ) : null}
      {task.usd > 0 ? (
        <Typography
          component="span"
          variant="caption"
          sx={{ ...FIGURE, minWidth: { md: 64 }, color: 'secondary.main' }}
        >
          {money(task.usd)}
        </Typography>
      ) : null}
    </Box>
  );
}

/** One task of a section: a row that opens its run, with its controls above the link; the task menu shows on hover or focus. */
export function TaskLine(props: TaskLineProps): ReactElement {
  const { view, task, owner, onView, place } = props;
  const [open, setOpen] = useState(false);
  const plainRunning = task.run?.state === 'working' && task.subtaskCounts === null && task.step !== null;
  const draggable = place !== undefined && task.runKey === null && props.onDrop !== undefined;
  return (
    <Box
      component="li"
      data-drag-group={place?.group}
      data-drag-index={place?.index}
      sx={{
        listStyle: 'none',
        position: 'relative',
        display: 'grid',
        gridTemplateColumns: { xs: '40px 24px minmax(0, 1fr)', md: '40px 24px minmax(0, 1fr) auto' },
        columnGap: 1,
        alignItems: 'start',
        minWidth: 0,
        px: 1,
        py: 1,
        borderTop: 1,
        borderColor: 'divider',
        '& .task-menu': { opacity: 0 },
        '&:hover .task-menu, &:focus-within .task-menu': { opacity: 1 },
        '@media (hover: none)': { pr: 6, '& .task-menu': { opacity: 1 } },
      }}
    >
      <Box sx={{ ...ABOVE_LINK, gridColumn: 1, gridRow: 1, height: 24, display: 'flex', alignItems: 'center' }}>
        {draggable && props.onDrop ? (
          <DragHandle label={task.title} id={task.slug} at={place} onDrop={props.onDrop} />
        ) : (
          <Toggle task={task} open={open} onToggle={() => setOpen(!open)} />
        )}
      </Box>
      <Box sx={{ gridColumn: 2, gridRow: 1, display: 'flex', alignItems: 'center', height: 24 }}>
        <RowIcon task={task} />
      </Box>
      <Box sx={{ gridColumn: 3, gridRow: 1, minWidth: 0 }}>
        <TitleLine task={task} />
      </Box>
      <Box sx={{ gridColumn: { xs: 3, md: 4 }, gridRow: { xs: 2, md: 1 }, minWidth: 0 }}>
        <Aside {...props} />
      </Box>
      {task.subtaskCounts !== null && task.status !== 'merged' ? (
        <Box sx={{ gridColumn: 3, gridRow: { xs: 3, md: 2 }, minWidth: 0 }}>
          <EpicBar task={task} />
        </Box>
      ) : null}
      {plainRunning && task.step !== null ? (
        <Box sx={{ gridColumn: 3, gridRow: { xs: 3, md: 2 }, minWidth: 0, mt: 0.5 }}>
          <StepBar phase={phaseOf(task.step)} />
        </Box>
      ) : null}
      <Box
        className="task-menu"
        sx={{
          ...ABOVE_LINK,
          position: 'absolute',
          top: '50%',
          right: 2,
          transform: 'translateY(-50%)',
          bgcolor: 'background.paper',
        }}
      >
        <TaskMenu view={view} task={task} owner={owner} onView={onView} />
      </Box>
      {open ? <EpicSubtasks name={view.name} task={task} /> : null}
    </Box>
  );
}
