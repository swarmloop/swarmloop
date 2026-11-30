import { useState, type ReactElement } from 'react';
import type { Route } from 'next';
import Link from 'next/link';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import type { BacklogView } from '@contract/backlog/backlog';
import { etaPhase } from '@contract/views/eta';
import { taskStateWord } from '@contract/states/state-words';
import { mergeBacklogTask } from '../../../lib/endpoints/backlog-endpoints';
import { localTime } from '../../../lib/format/format';
import { RunStateIcon, toneColor } from '../../run';
import { TaskFiles } from '../task-editing/task-files';
import { TaskMenu } from './task-menu';
import { taskDragProps } from './use-task-drop';

type Task = BacklogView['tasks'][number];

/** One backlog task on one line: state, title and note, a link to its run, and Merge for the owner while it waits for the OK. */
export function BacklogTaskRow({
  view,
  task,
  owner,
  onView,
}: {
  view: BacklogView;
  task: Task;
  owner: boolean;
  onView: (view: BacklogView) => void;
}): ReactElement {
  const [merging, setMerging] = useState(false);
  const [refusal, setRefusal] = useState('');
  const { run } = task;
  const word = taskStateWord(
    run && etaPhase(run.state, run.stateReason) === 'person' ? { status: task.status, run } : { status: task.status },
    localTime,
  );
  const color = toneColor(word.tone);
  const merge = async (): Promise<void> => {
    setMerging(true);
    setRefusal('');
    try {
      onView(await mergeBacklogTask(view.name, task.slug));
    } catch (error) {
      setRefusal(error instanceof Error ? error.message : 'The merge was refused.');
    } finally {
      setMerging(false);
    }
  };
  return (
    <Box
      component="li"
      {...(task.runKey === null ? taskDragProps(task.slug) : {})}
      sx={{ listStyle: 'none', minWidth: 0, py: 0.5 }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
        <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, color, flexShrink: 0 }}>
          <RunStateIcon view={word} size={16} />
          <Typography component="span" variant="caption" sx={{ color }}>
            {word.word}
          </Typography>
        </Box>
        <Typography variant="body2" noWrap sx={{ minWidth: 0, flex: '1 1 0' }}>
          {task.title}
        </Typography>
        {task.runKey ? (
          <Box
            component={Link}
            href={`/runs/${task.runKey}` as Route}
            aria-label={`Open run ${task.title}`}
            sx={{ flexShrink: 0, fontSize: 13 }}
          >
            Open run
          </Box>
        ) : null}
        {owner && task.waitsForOk ? (
          <Button size="small" variant="contained" disabled={merging} onClick={() => void merge()}>
            Merge
          </Button>
        ) : null}
        <TaskMenu view={view} task={task} owner={owner} onView={onView} />
      </Box>
      {task.note !== '' ? (
        <Typography variant="caption" color="text.secondary" sx={{ pl: 3, display: 'block' }}>
          {task.note}
        </Typography>
      ) : null}
      <TaskFiles view={view} task={task} owner={owner} onView={onView} />
      {refusal !== '' ? (
        <Typography role="alert" variant="caption" color="error" sx={{ pl: 3, display: 'block' }}>
          {refusal}
        </Typography>
      ) : null}
    </Box>
  );
}
