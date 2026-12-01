import { useState, type ReactElement } from 'react';
import type { Route } from 'next';
import Link from 'next/link';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import LinearProgress from '@mui/material/LinearProgress';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import type { BacklogView } from '@contract/backlog/backlog';
import { etaPhase } from '@contract/views/eta';
import { taskStateWord, type StateWord } from '@contract/states/state-words';
import { mergeBacklogTask } from '../../../lib/endpoints/backlog-endpoints';
import { duration, localTime, money } from '../../../lib/format/format';
import { RunStateIcon, toneColor } from '../../run';
import type { Task } from './milestone-groups';

/**
 * The least width in px of each column of a task row, in order. The title column (the fourth) takes the room that is
 * left, and keeps at least this much before the board shows cards.
 */
const ROW_TRACKS = [40, 28, 56, 16, 160, 120, 40, 72, 128, 112];
const TITLE_TRACK = 3;

/** The gap between the columns of a row, in px. */
export const ROW_GAP = 8;

/** The padding at each side of a row, in px. */
export const ROW_PADDING = 8;

/** The columns of a task row; every row and subtask row of the board uses them, so the columns line up. */
export const ROW_COLUMNS = ROW_TRACKS.map((width, index) =>
  index === TITLE_TRACK ? 'minmax(0, 1fr)' : `${width}px`,
).join(' ');

/** The width a task row needs: its columns, the gaps between them and its padding. A narrower board shows cards. */
export const ROW_WIDTH =
  ROW_TRACKS.reduce((sum, width) => sum + width, 0) + ROW_GAP * (ROW_TRACKS.length - 1) + 2 * ROW_PADDING;

/** The word of a task: its run's own word while the run waits for a person or has failed, else the task's own. */
export function taskWord(task: Task): StateWord {
  const { run } = task;
  return taskStateWord(
    run && etaPhase(run.state, run.stateReason) === 'person' ? { status: task.status, run } : { status: task.status },
    localTime,
  );
}

/** True while the task's run is working on it. */
export function isRunning(task: Pick<Task, 'run'>): boolean {
  return task.run?.state === 'working';
}

/** The state of a task or a subtask: the icon and word, and while it runs its step and a thin progress bar. */
export function StateCell({
  word,
  step,
  progress,
}: {
  word: StateWord;
  step: string | null;
  /** The share of the run that is done, 0 to 1; null shows a bar of unknown length; undefined shows no bar. */
  progress?: number | null;
}): ReactElement {
  const color = toneColor(word.tone);
  return (
    <Box sx={{ minWidth: 0 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0 }}>
        <RunStateIcon view={word} size={16} />
        <Typography component="span" variant="caption" sx={{ color, overflowWrap: 'anywhere' }}>
          {word.word}
        </Typography>
      </Box>
      {progress !== undefined ? (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
          <LinearProgress
            aria-label="Run progress"
            variant={progress === null ? 'indeterminate' : 'determinate'}
            value={progress === null ? undefined : Math.round(progress * 100)}
            sx={{ flex: '1 1 0', height: 3, borderRadius: 1 }}
          />
          {step ? (
            <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
              {step}
            </Typography>
          ) : null}
        </Box>
      ) : null}
    </Box>
  );
}

/** How far a run is: the time it has taken against the time it has taken and has left; null when no time is left to go by. */
export function runProgress(elapsedMs: number, etaMs: number | null): number | null {
  return etaMs === null || elapsedMs + etaMs === 0 ? null : elapsedMs / (elapsedMs + etaMs);
}

/** How many requirements a task covers; the tooltip lists them. */
export function CoversCell({ covers }: { covers: string[] }): ReactElement {
  return (
    <Tooltip title={covers.length === 0 ? 'Covers no requirement' : `Covers ${covers.join(', ')}`}>
      <Typography component="span" variant="caption" aria-label={`Covers ${covers.length}`} sx={{ textAlign: 'right' }}>
        {covers.length}
      </Typography>
    </Tooltip>
  );
}

/** What a task or a subtask cost; empty until something is spent. */
export function CostCell({ usd }: { usd: number }): ReactElement {
  return (
    <Typography component="span" variant="caption" sx={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
      {usd > 0 ? money(usd) : ''}
    </Typography>
  );
}

/** The time of a task: elapsed and the time left while it runs, the total once it is done; empty before it starts. */
export function TimeCell({
  elapsedMs,
  etaMs,
  running,
}: {
  elapsedMs: number;
  etaMs: number | null;
  running: boolean;
}): ReactElement {
  const text =
    elapsedMs === 0 && etaMs === null
      ? ''
      : running && etaMs !== null
        ? `${duration(elapsedMs)} · ~${duration(etaMs)} left`
        : duration(elapsedMs);
  return (
    <Typography component="span" variant="caption" sx={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
      {text}
    </Typography>
  );
}

/** Merge for the owner while the task is green and waits for the OK; a refusal shows under it as one line. */
export function MergeCell({
  view,
  task,
  onView,
}: {
  view: BacklogView;
  task: Task;
  onView: (view: BacklogView) => void;
}): ReactElement | null {
  const [merging, setMerging] = useState(false);
  const [refusal, setRefusal] = useState('');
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
    <>
      <Button size="small" variant="contained" disabled={merging} onClick={() => void merge()}>
        Merge
      </Button>
      {refusal !== '' ? (
        <Typography role="alert" variant="caption" color="error" sx={{ flexBasis: '100%' }}>
          {refusal}
        </Typography>
      ) : null}
    </>
  );
}

/** The links of a task: to its run and to each merge request of its run. */
export function TaskLinks({ task }: { task: Task }): ReactElement {
  return (
    <>
      <Box
        component={Link}
        href={`/runs/${task.key}` as Route}
        aria-label={`Open run ${task.title}`}
        sx={{ fontSize: 13 }}
      >
        Run
      </Box>
      {task.mergeRequests.map((url, index) => (
        <Box
          key={url}
          component="a"
          href={url}
          target="_blank"
          rel="noreferrer"
          aria-label={`Merge request ${index + 1} of ${task.title}`}
          sx={{ fontSize: 13 }}
        >
          {`MR ${index + 1}`}
        </Box>
      ))}
    </>
  );
}
