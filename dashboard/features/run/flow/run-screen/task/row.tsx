import { useState, type ReactElement } from 'react';
import Link from 'next/link';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Collapse from '@mui/material/Collapse';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { alpha } from '@mui/material/styles';
import type { TaskEntry } from '@contract/api';
import { taskStateWord } from '@contract/states/state-words';
import type { RevisionMark } from '../../../conversation/entries/revision-marks';
import { DisclosureIcon } from '../../../../../components/ui/disclosure-icon';
import { ConfirmDialog } from '../../../../shell';
import { duration, localTime, money } from '../../../../../lib/format/format';
import { runPath } from '../../../../../lib/view-paths';
import { RunStateIcon } from '../../../../../components/ui/status/state-icon';
import { toneColor } from '../../../../../components/ui/status/tone-color';
import { TaskEta } from './eta';
import { TaskDetails } from './details';
import { taskNotes } from './notes';

/** The row's button: the plan before the task has a result, the changes after. */
function detailsLabel(task: TaskEntry): string {
  const result = task.run?.result;
  return result ? `Changes · ${result.files.length} ${result.files.length === 1 ? 'file' : 'files'}` : 'Plan';
}

/** One task on two lines: its title, time left, time and cost, then its id, state, step and dependencies, with a short caption only when it waits or needs a person, and its plan and result on demand. `dependents` are the titles of the tasks that depend on it. */
export function TaskRow({
  task,
  now,
  dependents,
  onSkip,
  mark,
}: {
  task: TaskEntry;
  now: number;
  dependents: string[];
  onSkip: (taskId: string) => Promise<unknown>;
  /** Set when the latest plan change added or changed this task. */
  mark?: RevisionMark | null;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const [skipping, setSkipping] = useState(false);
  const word = taskStateWord(task, localTime);
  const color = toneColor(word.tone);
  const step = task.status === 'running' && task.run ? ` · ${task.run.currentStep.replaceAll('-', ' ')}` : '';
  const hasDetails = task.files.length > 0 || task.proof !== '' || task.run?.result !== undefined;
  const { tip, caption } = taskNotes(task, word);
  const summary = (
    <>
      <Box sx={{ color, flexShrink: 0, display: 'inline-flex' }}>
        <RunStateIcon view={{ ...word, tip }} size={16} />
      </Box>
      <Box sx={{ minWidth: 0, flex: '1 1 0', display: 'grid', gap: 0.25 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
          <Tooltip title={task.title}>
            <Typography variant="body2" noWrap sx={{ minWidth: 0, flex: '1 1 0', fontWeight: 500 }}>
              {task.title}
            </Typography>
          </Tooltip>
          <TaskEta task={task} now={now} />
          {task.run ? (
            <Typography
              component="span"
              variant="caption"
              color="text.secondary"
              sx={{ flexShrink: 0, fontFamily: 'var(--font-mono)' }}
            >
              {duration(task.run.durationMs)} · {money(task.run.usd)}
            </Typography>
          ) : null}
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', columnGap: 1, minWidth: 0 }}>
          <Typography component="span" variant="caption" color="text.secondary" sx={{ fontFamily: 'var(--font-mono)' }}>
            {task.id}
          </Typography>
          <Typography component="span" variant="caption" sx={{ color }}>
            {word.word}
            {step}
          </Typography>
          <Typography component="span" variant="caption" color="text.secondary">
            {task.depends.length > 0 ? 'after ' : 'first'}
            {task.depends.length > 0 ? (
              <Box component="span" sx={{ fontFamily: 'var(--font-mono)' }}>
                {task.depends.join(', ')}
              </Box>
            ) : null}
          </Typography>
          {mark ? (
            <Typography component="span" variant="caption" color="primary">
              {mark === 'added' ? 'New in this plan' : 'Changed in this plan'}
            </Typography>
          ) : null}
        </Box>
      </Box>
    </>
  );
  const line = { display: 'flex', alignItems: 'center', gap: 1, flex: '1 1 0', minWidth: 0 };
  return (
    <Box
      component="li"
      sx={(theme) => ({
        listStyle: 'none',
        minWidth: 0,
        px: 2,
        py: 1.25,
        borderBottom: 1,
        borderColor: 'divider',
        '&:last-child': { borderBottom: 0 },
        ...(mark ? { bgcolor: alpha(theme.palette.primary.main, 0.1) } : {}),
      })}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0 }}>
        {task.run ? (
          <Box
            component={Link}
            href={runPath(task.run.key)}
            aria-label={`Open run ${task.title}`}
            sx={{
              ...line,
              color: 'inherit',
              textDecoration: 'none',
              '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 2 },
            }}
          >
            {summary}
          </Box>
        ) : (
          <Box sx={line}>{summary}</Box>
        )}
        {hasDetails ? (
          <Tooltip title={detailsLabel(task)}>
            <IconButton
              size="small"
              aria-label={detailsLabel(task)}
              aria-expanded={open}
              onClick={() => setOpen(!open)}
            >
              <DisclosureIcon open={open} />
            </IconButton>
          </Tooltip>
        ) : null}
      </Box>
      {caption !== '' || task.status === 'blocked' ? (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, pl: 3, minWidth: 0 }}>
          {caption !== '' ? (
            <Typography variant="caption" color="text.secondary">
              {caption}
            </Typography>
          ) : null}
          {task.status === 'blocked' ? (
            <Button size="small" onClick={() => setSkipping(true)}>
              Skip task
            </Button>
          ) : null}
        </Box>
      ) : null}
      <ConfirmDialog
        open={skipping}
        title={`Skip task ${task.id}?`}
        body={`Its subtask run stops and its work is not merged. ${
          dependents.length > 0
            ? `${dependents.join(', ')} go on as if it were merged.`
            : 'No other task depends on it.'
        } The epic's final review checks the whole result.`}
        verb="Skip task"
        tone="danger"
        onConfirm={() => onSkip(task.id)}
        onClose={() => setSkipping(false)}
      />
      <Collapse in={open} unmountOnExit>
        <TaskDetails files={task.files} proof={task.proof} result={task.run?.result} />
      </Collapse>
    </Box>
  );
}
