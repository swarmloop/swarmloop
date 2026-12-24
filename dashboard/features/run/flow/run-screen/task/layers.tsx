import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import type { FlowView, TaskEntry } from '@contract/api';
import { epicFigures } from '@contract/steps/epic-figures';
import { needsPerson } from '@contract/states/state-words';
import { orderTasks, taskGroup } from '@contract/steps/task-order';
import type { PlanRevision } from '@contract/backlog/plan-chat';
import type { RunEta } from '@contract/views/eta';
import { markOf } from '../../../conversation/entries/revision-marks';
import { Segments } from '../../../../../components/ui/progress/segments';
import { etaText } from '../../../../../lib/format/eta-words';
import { duration, localTime, money } from '../../../../../lib/format/format';
import { TaskRow } from './row';

/** The titles of the tasks that depend on `task`. */
function dependentsOf(task: TaskEntry, tasks: TaskEntry[]): string[] {
  return tasks.filter((other) => other.depends.includes(task.id)).map((other) => other.title);
}

/** When the epic should be done while it has time left; the words of etaText otherwise, so a run past its end says it takes longer than usual. */
function EpicEta({ eta, now }: { eta: RunEta; now: number }): ReactElement {
  const words = etaText(eta, now);
  return (
    <Typography variant="body2" color="text.secondary" sx={{ ml: 'auto' }}>
      {words.leftMs === null || eta.doneAt === null ? words.text : `done about ${localTime(eta.doneAt)}`}
    </Typography>
  );
}

/** The tasks of a split plan: the tasks line, the bar, every task as a row in the shared task order, then the merge queue. `epic` is set once a task has started, with the parent's own cost in `ownUsd`. */
export function TaskLayers({
  tasks: planned,
  now,
  epic,
  ownUsd = 0,
  eta,
  mergeQueue,
  onSkip,
  revision = null,
}: {
  tasks: TaskEntry[];
  now: number;
  epic?: FlowView['epic'];
  ownUsd?: number;
  /** The epic's own time left. */
  eta?: RunEta;
  mergeQueue?: { id: string; title: string }[];
  onSkip: (taskId: string) => Promise<unknown>;
  /** The latest plan change: the tasks it added or changed are marked. */
  revision?: PlanRevision | null;
}): ReactElement {
  const tasks = [...planned].sort((a, b) => a.index - b.index);
  const { open, settled } = orderTasks(tasks, (task) =>
    taskGroup(task.status, task.run !== undefined && needsPerson(task.run.state, task.run.stateReason)),
  );
  const count = (status: TaskEntry['status']): number => tasks.filter((task) => task.status === status).length;
  const merged = count('merged');
  const skipped = count('skipped');
  const running = count('running');
  const waiting = tasks.length - merged - skipped - running;
  const figures = epic
    ? epicFigures(
        {
          epicUsd: epic.usd,
          ownUsd,
          epicMs: epic.durationMs,
          taskCount: tasks.length,
          // No time worked yet, as before the first subtask starts, has no tooltip.
          workedMs: epic.workedMs > 0 ? epic.workedMs : null,
        },
        { money, duration },
      )
    : null;
  const row = (task: TaskEntry): ReactElement => (
    <TaskRow
      key={`${task.title} ${task.proof}`}
      task={task}
      now={now}
      dependents={dependentsOf(task, tasks)}
      onSkip={onSkip}
      mark={markOf(revision, task.title)}
    />
  );
  const counts = [
    `${merged} merged`,
    `${running} running`,
    `${waiting} waiting`,
    ...(skipped > 0 ? [`${skipped} skipped`] : []),
  ].join(' · ');
  return (
    <Box component="section" aria-label="Tasks" sx={{ display: 'grid', gap: 1.5, minWidth: 0 }}>
      <Box sx={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', columnGap: 2, rowGap: 0.5 }}>
        <Typography variant="subtitle2">{`${tasks.length} tasks`}</Typography>
        <Typography variant="body2" color="text.secondary">
          {counts}
        </Typography>
        {figures ? (
          <Tooltip title={figures.workedTip}>
            <Typography variant="body2" color="text.secondary">
              <Box component="span" sx={{ color: 'secondary.main', fontFamily: 'var(--font-mono)' }}>
                {figures.tasksMoney}
              </Box>
              {` in tasks, ${money(ownUsd)} the epic's own`}
            </Typography>
          </Tooltip>
        ) : null}
        {eta ? <EpicEta eta={eta} now={now} /> : null}
      </Box>
      <Segments
        shape="bar"
        label="Subtasks"
        segments={[
          { key: 'merged', value: merged, color: 'var(--chart-done)', label: 'merged' },
          { key: 'running', value: running, color: 'var(--chart-active)', label: 'running' },
          { key: 'skipped', value: skipped, color: 'var(--swarmloop-skipped)', label: 'skipped' },
          { key: 'waiting', value: waiting, color: 'divider', label: 'waiting' },
        ]}
      />
      <Box
        component="ul"
        sx={{ m: 0, p: 0, display: 'grid', border: 1, borderColor: 'divider', borderRadius: 1, overflow: 'hidden' }}
      >
        {[...open, ...settled].map(row)}
      </Box>
      {mergeQueue?.length ? (
        <Box component="section" aria-label="Merge queue">
          <Typography variant="caption" color="text.secondary">
            Merge queue
          </Typography>
          {mergeQueue.map((task) => (
            <Typography key={task.title} variant="body2" sx={{ pl: 1 }}>
              {task.title}
            </Typography>
          ))}
        </Box>
      ) : null}
    </Box>
  );
}
