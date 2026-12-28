'use client';

import { useState } from 'react';
import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemButton from '@mui/material/ListItemButton';
import type { SxProps, Theme } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { RunSummary } from '@contract/api';
import type { StateTone } from '@contract/states/run-state';
import type { StepProgress } from '@contract/views/run-progress';
import { epicFigures } from '@contract/steps/epic-figures';
import { taskGroup } from '@contract/steps/task-order';
import { stepSegments } from '../../../components/ui/progress/step-segments';
import { DisclosureIcon } from '../../../components/ui/disclosure-icon';
import { hoursMinutes, money } from '../../../lib/format/format';
import { runWord } from '../../../components/ui/run-word';
import { toneColor } from '../../../components/ui/status/tone-color';
import { orderedTasks, statusOf, taskCountsOf } from './epic-tasks';
import { useEpicTasks } from './use-epic-tasks';
import { RunRow } from '../rows/run-row';
import { TaskLine } from './task-line';

/** Segment sizes of the progress bar: how many tasks are in each group, from the plan's per-status counts. */
function barCounts(counts: ReturnType<typeof taskCountsOf>): StepProgress {
  const bar = { done: 0, running: 0, waiting: 0, blocked: 0 };
  const key = { settled: 'done', running: 'running', waiting: 'waiting', person: 'blocked' } as const;
  for (const [status, count] of Object.entries(counts)) {
    bar[key[taskGroup(status as Parameters<typeof taskGroup>[0])]] += count;
  }
  return bar;
}

/** A parent run and its tasks on one surface: a two-line row, a progress bar, and the tasks hanging under a guide line. */
export function EpicGroup({
  run,
  tasks,
  selected,
  now,
  backlog,
  onOpen,
  onRemove,
}: {
  run: RunSummary;
  tasks: RunSummary[];
  selected: string;
  now: number;
  /** The selected backlog's name, carried by the row's link. */
  backlog: string | null;
  onOpen: (key: string) => void;
  onRemove: (run: RunSummary) => void;
}): ReactElement {
  const [override, setOverride] = useState<boolean | undefined>(undefined);
  const [settledOpen, setSettledOpen] = useState(false);
  const open = override ?? run.tasksNeedLook === true;
  useEpicTasks(run, open, tasks.length > 0);
  const counts = taskCountsOf(run, tasks);
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  const figures = run.epic
    ? epicFigures(
        { epicUsd: run.epic.usd, ownUsd: run.usd, epicMs: run.epic.durationMs, taskCount: total, workedMs: null },
        { money, duration: hoursMinutes },
      )
    : undefined;
  const blocked = counts.blocked ?? 0;
  const needsYou = tasks.filter((task) => runWord(task).tone === 'person').length;
  const { open: openTasks, settled } = orderedTasks(tasks);
  const skipped = settled.filter((task) => statusOf(task) === 'skipped').length;
  const merged = settled.length - skipped;
  const tinted = (tone: StateTone, text: string): { text: string; sx: SxProps<Theme> } => ({
    text,
    sx: { color: toneColor(tone) },
  });
  return (
    <Box
      component="li"
      sx={{ listStyle: 'none', mb: 1.5, borderRadius: 1, bgcolor: open ? 'action.hover' : undefined, py: 0.25 }}
    >
      <List disablePadding>
        <RunRow
          run={run}
          selected={!open && run.key === selected}
          now={now}
          backlog={backlog}
          figures={figures}
          bar={{
            segments: stepSegments(barCounts(counts)),
            label: `${counts.merged ?? 0} of ${total} tasks merged`,
          }}
          onOpen={onOpen}
          onRemove={onRemove}
          toggle={
            <IconButton
              size="small"
              aria-label={`${open ? 'Collapse' : 'Expand'} subtasks of ${run.title}`}
              aria-expanded={open}
              sx={{
                p: 0,
                width: 22,
                height: 22,
                flexShrink: 0,
                border: 1,
                borderColor: 'divider',
                borderRadius: 1,
                '& .MuiSvgIcon-root': { fontSize: 16 },
              }}
              onClick={(event) => {
                event.stopPropagation();
                setOverride(!open);
              }}
            >
              <DisclosureIcon open={open} />
            </IconButton>
          }
          extras={[
            { text: `${total} tasks` },
            { text: `${counts.merged ?? 0} merged` },
            ...(blocked > 0 ? [tinted('error', `${blocked} blocked`)] : []),
            ...(needsYou > 0 ? [tinted('person', `${needsYou} needs you`)] : []),
          ]}
        />
      </List>
      {open ? (
        <Box sx={{ ml: 2.5, pl: 1, position: 'relative' }}>
          <Box aria-hidden data-testid="guide-line" sx={GUIDE} />
          <List disablePadding aria-label={`Tasks of ${run.title}`}>
            {openTasks.map((task) => (
              <TaskLine
                key={task.key}
                run={task}
                selected={task.key === selected}
                onOpen={onOpen}
                onRemove={onRemove}
              />
            ))}
            {settled.length > 0 && !settledOpen ? (
              <ListItem disablePadding disableGutters>
                <ListItemButton component="div" data-nav onClick={() => setSettledOpen(true)} sx={{ py: 0.25, px: 1 }}>
                  <Typography variant="caption" color="text.secondary">
                    {`✓ ${merged} merged${skipped > 0 ? ` · ${skipped} skipped` : ''}`}
                  </Typography>
                </ListItemButton>
              </ListItem>
            ) : null}
            {settledOpen
              ? settled.map((task) => (
                  <TaskLine
                    key={task.key}
                    run={task}
                    selected={task.key === selected}
                    onOpen={onOpen}
                    onRemove={onRemove}
                  />
                ))
              : null}
          </List>
        </Box>
      ) : null}
    </Box>
  );
}

/** The thin vertical line from the arrow down along the open tasks. */
const GUIDE = {
  position: 'absolute',
  left: 0,
  top: 2,
  bottom: 2,
  width: '1px',
  bgcolor: 'text.disabled',
} as const;
