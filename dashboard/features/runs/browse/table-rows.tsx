'use client';

import { useState } from 'react';
import type { MouseEvent, ReactElement } from 'react';
import Link from 'next/link';
import type { Route } from 'next';
import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import ListItemButton from '@mui/material/ListItemButton';
import type { RunSummary } from '@contract/api';
import { isPlanned } from '@contract/states/planned';
import { waitsOnWatchedMerge } from '@contract/states/waits';
import { BacklogLabel } from '../../../components/ui/backlog-label';
import { DisclosureIcon } from '../../../components/ui/disclosure-icon';
import { hoursMinutes, localTime, money } from '../../../lib/format/format';
import { PassFailureNote } from '../../../components/ui/pass-failure-note';
import { runWord } from '../../../components/ui/run-word';
import { RunStateIcon } from '../../../components/ui/status/state-icon';
import { isEpicRow } from '../epics/epic-tasks';
import { useEpicTasks } from '../epics/use-epic-tasks';
import { RowDelete, useRowReveal } from '../rows/row-delete';

const MONO = 'var(--font-mono)';

/** The columns of a row: toggle, state icon, title and key, backlog, outcome, time, cost, ended, remove. */
export const ROW_COLUMNS = '28px 24px minmax(0, 1fr) 210px 100px 90px 80px 60px 28px';

/** The colour of an outcome word: green for merged, red for failed, quiet for any other. */
const OUTCOME_COLORS: Record<string, string> = { merged: 'success.main', failed: 'error.main' };

/** A run whose work is done and that swarmloop still watches for its merge: it is active, so it is not shown as ended. */
function awaitsMerge(run: RunSummary): boolean {
  return waitsOnWatchedMerge(run.state, run.stateReason);
}

/** The outcome column: how the run ended, the step it is at, or the state word of a planned or merge-waiting run. */
function outcomeWord(run: RunSummary): string {
  if (run.state === 'failed') return 'failed';
  if (run.outcome) return run.outcome;
  if (isPlanned(run.state, run.stateReason) || awaitsMerge(run)) return runWord(run).word;
  return run.currentStep.replace(/[-_]/g, ' ');
}

function isPlainClick(event: MouseEvent): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

/** One run as a table row; a plain click on it opens the run, and its title stays a link for a new tab. */
function RunTableRow({
  run,
  toggle,
  indent = false,
  onOpen,
  onRemove,
}: {
  run: RunSummary;
  toggle?: ReactElement;
  indent?: boolean;
  onOpen: (key: string) => void;
  onRemove: (run: RunSummary) => void;
}): ReactElement {
  const { shown, handlers } = useRowReveal();
  const view = runWord(run);
  const outcome = outcomeWord(run);
  return (
    <ListItemButton
      component="li"
      data-nav
      {...handlers}
      onClick={() => onOpen(run.key)}
      sx={{
        display: 'grid',
        gridTemplateColumns: ROW_COLUMNS,
        columnGap: 1.5,
        alignItems: 'center',
        px: 2.5,
        py: 1.25,
        borderTop: 1,
        borderColor: 'divider',
        listStyle: 'none',
      }}
    >
      <Box>{toggle}</Box>
      <Box sx={{ display: 'flex' }}>
        <RunStateIcon view={view} size={18} />
      </Box>
      <Box sx={{ minWidth: 0, pl: indent ? 2 : 0 }}>
        <Box
          component={Link}
          href={`/runs/${run.key}` as Route}
          prefetch={false}
          onClick={(event: MouseEvent) => {
            if (isPlainClick(event)) {
              event.preventDefault();
            } else {
              event.stopPropagation();
            }
          }}
          sx={{
            display: 'block',
            color: 'text.primary',
            fontSize: 14,
            textDecoration: 'none',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {run.title}
        </Box>
        <PassFailureNote failure={run.lastPassFailure ?? null} />
        <Box sx={{ fontFamily: MONO, fontSize: 12, color: 'text.secondary', overflowWrap: 'anywhere' }}>{run.key}</Box>
      </Box>
      <Box sx={{ minWidth: 0 }}>{run.backlog ? <BacklogLabel label={run.backlog} /> : null}</Box>
      <Box sx={{ fontSize: 13, color: OUTCOME_COLORS[outcome] ?? 'text.secondary' }}>{outcome}</Box>
      <Box sx={{ fontSize: 13, textAlign: 'right' }}>{hoursMinutes(run.epic?.durationMs ?? run.durationMs)}</Box>
      <Box sx={{ fontFamily: MONO, fontSize: 13, textAlign: 'right', color: 'secondary.main' }}>
        {money(run.epic?.usd ?? run.usd)}
      </Box>
      <Box sx={{ fontFamily: MONO, fontSize: 13, textAlign: 'right', color: 'text.secondary' }}>
        {run.endedAt && !awaitsMerge(run) ? localTime(run.endedAt) : ''}
      </Box>
      <RowDelete run={run} shown={shown} onRemove={onRemove} />
    </ListItemButton>
  );
}

/** A top-level run; an epic opens to its subtasks as indented rows. */
export function RunTableGroup({
  run,
  tasks,
  onOpen,
  onRemove,
}: {
  run: RunSummary;
  tasks: RunSummary[];
  onOpen: (key: string) => void;
  onRemove: (run: RunSummary) => void;
}): ReactElement {
  const [open, setOpen] = useState(false);
  useEpicTasks(run, open, tasks.length > 0);
  const toggle = !isEpicRow(run, tasks) ? undefined : (
    <IconButton
      size="small"
      aria-label={`${open ? 'Collapse' : 'Expand'} subtasks of ${run.title}`}
      aria-expanded={open}
      sx={{ p: 0, width: 22, height: 22 }}
      onClick={(event) => {
        event.stopPropagation();
        setOpen(!open);
      }}
    >
      <DisclosureIcon open={open} />
    </IconButton>
  );
  return (
    <>
      <RunTableRow run={run} toggle={toggle} onOpen={onOpen} onRemove={onRemove} />
      {open
        ? tasks.map((task) => <RunTableRow key={task.key} run={task} indent onOpen={onOpen} onRemove={onRemove} />)
        : null}
    </>
  );
}
