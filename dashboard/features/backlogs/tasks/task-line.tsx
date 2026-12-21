import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import type { BacklogView } from '@contract/backlog/backlog';
import { settled } from '@contract/steps/subtask';
import { TaskRow } from '../../../components/ui/rows/task-row';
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

export interface TaskLineProps {
  view: BacklogView;
  task: Task;
  owner: boolean;
  onView: (view: BacklogView) => void;
  /** The task's place in its whole milestone group; given to the Up next rows, which can be dragged. */
  place?: DragTarget & { count: number };
  onDrop?: (id: string, target: DragTarget) => void;
  /** The milestone's name the row shows after its slug, such as `M8`; given on All milestones only. */
  milestone?: string;
}

/** The slug of the first task this one depends on that is not merged or skipped yet. */
function waitsFor(view: BacklogView, task: Task): string | null {
  const slug = task.depends.find((depended) => {
    const found = view.tasks.find((item) => item.slug === depended);
    return found !== undefined && !settled(found);
  });
  return slug ?? null;
}

/** The state icon of a row: a hollow circle while the task has not started, else the icon of its state, a skipped task with no run included. */
function RowIcon({ task }: { task: Task }): ReactElement {
  const word = taskWord(task);
  const started = task.runKey !== null || settled(task);
  return <RunStateIcon view={started ? word : { ...word, tone: 'neutral', icon: 'not-started' }} size={20} />;
}

/** The bar under a title: the stage bar of a running plain task, the subtask bar of an unmerged epic, else none. */
function barOf(task: Task): ReactElement | undefined {
  if (task.subtaskCounts !== null) {
    return task.status === 'merged' ? undefined : <EpicBar task={task} />;
  }
  return task.run?.state === 'working' && task.step !== null ? <StepBar phase={phaseOf(task.step)} /> : undefined;
}

/** What an Up next row waits for or Run now, then Merge, at the left of the time and the money. */
function Aside({ view, task, owner, onView, place }: TaskLineProps): ReactElement {
  const upNext = place !== undefined && task.runKey === null;
  const waitsSlug = upNext ? waitsFor(view, task) : null;
  return (
    <>
      {waitsSlug !== null ? (
        <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>
          {`waits for ${waitsSlug}`}
        </Typography>
      ) : null}
      {upNext && waitsSlug === null && owner ? <RunNowButton view={view} slug={task.slug} onView={onView} /> : null}
      {owner && task.waitsForOk ? <MergeCell view={view} task={task} onView={onView} /> : null}
    </>
  );
}

/** One task of a section: a row that opens its run, with its controls above the link; the task menu shows on hover or focus. */
export function TaskLine(props: TaskLineProps): ReactElement {
  const { view, task, owner, onView, place } = props;
  const draggable = place !== undefined && task.runKey === null && props.onDrop !== undefined;
  return (
    <Box
      component="li"
      data-drag-group={place?.group}
      data-drag-index={place?.index}
      sx={{ listStyle: 'none', minWidth: 0, borderTop: 1, borderColor: 'divider' }}
    >
      <TaskRow
        title={task.title}
        href={`/runs/${task.key}`}
        slug={task.slug}
        tag={props.milestone}
        icon={<RowIcon task={task} />}
        time={task.elapsedMs > 0 ? hoursMinutes(task.elapsedMs) : undefined}
        money={task.usd > 0 ? money(task.usd) : undefined}
        caption={task.subtaskCounts === null ? undefined : <EpicCount task={task} />}
        bar={barOf(task)}
        toggle={task.subtaskCounts !== null}
        running={task.run?.state === 'working'}
        handle={
          draggable && props.onDrop ? (
            <DragHandle label={task.title} id={task.slug} at={place} onDrop={props.onDrop} />
          ) : undefined
        }
        aside={<Aside {...props} />}
        menu={<TaskMenu view={view} task={task} owner={owner} onView={onView} />}
      >
        <EpicSubtasks name={view.name} slug={task.slug} />
      </TaskRow>
    </Box>
  );
}
