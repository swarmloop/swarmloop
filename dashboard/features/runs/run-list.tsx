'use client';

import type { KeyboardEvent, ReactElement } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import type { Route } from 'next';
import Link from 'next/link';
import MuiLink from '@mui/material/Link';
import List from '@mui/material/List';
import Skeleton from '@mui/material/Skeleton';
import Typography from '@mui/material/Typography';
import type { RunSummary } from '@contract/api';
import { EpicGroup } from './epics/epic-group';
import { isEpicRow } from './epics/epic-tasks';
import { RunRow } from './rows/run-row';
import { LeftPanel } from '../../components/ui/panel/left-panel';

/** Moves focus to the previous or next row, task line or fold button in the list. */
function moveFocus(event: KeyboardEvent<HTMLElement>): void {
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  if (step === undefined || !event.currentTarget.contains(event.target as Node)) {
    return;
  }
  const stops = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-nav]')];
  const at = stops.findIndex((stop) => stop.contains(document.activeElement));
  const next = stops[at < 0 ? (step > 0 ? 0 : stops.length - 1) : at + step];
  if (next) {
    event.preventDefault();
    next.focus();
  }
}

function RowSkeletons(): ReactElement {
  return (
    <Box aria-label="Loading runs" sx={{ px: 1.5, pt: 2 }}>
      {[0, 1, 2, 3].map((index) => (
        <Skeleton key={index} variant="rounded" height={40} sx={{ mb: 1 }} />
      ))}
    </Box>
  );
}

/** The Runs page on one part, for the selected backlog when there is one. */
function runsPage(show: 'planned' | 'done', backlog: string | null): Route {
  const query = new URLSearchParams({ show, ...(backlog === null ? {} : { backlog }) });
  return `/runs?${query.toString()}` as Route;
}

/** A link of the footer: the part's word, and its count once it is known. */
function FooterLink({ href, word, count }: { href: Route; word: string; count: number | null }): ReactElement {
  return (
    <MuiLink component={Link} prefetch={false} href={href} variant="body2" color="text.secondary" underline="hover">
      {word}
      {count === null ? null : (
        <>
          {' '}
          <Box component="span" sx={{ color: 'text.primary' }}>
            {count}
          </Box>
        </>
      )}
    </MuiLink>
  );
}

/** The active runs of the selected backlog as one list, with the backlog's Planned and Done counts below. */
export function RunList({
  tops,
  subtasks,
  backlog,
  planned,
  done,
  selected,
  now,
  loaded,
  error,
  onRetry,
  onNew,
  newBlockedBy,
  onOpen,
  onRemove,
}: {
  /** The top-level runs in panel order, and each epic's subtasks. */
  tops: RunSummary[];
  subtasks: Map<string, RunSummary[]>;
  /** The selected backlog's name; null with no backlog. */
  backlog: string | null;
  /** The selected backlog's task counts; null until its figures are loaded. */
  planned: number | null;
  done: number | null;
  selected: string;
  now: number;
  /** False until the first runs list arrived; the list shows placeholders, never the empty text. */
  loaded: boolean;
  error: string | null;
  onRetry: () => void;
  onNew: () => void;
  /** What a person must fix before a run can start; '+ New' is off with these words as its hover text. */
  newBlockedBy?: string;
  onOpen: (key: string) => void;
  onRemove: (run: RunSummary) => void;
}): ReactElement {
  const rowOf = (run: RunSummary): ReactElement => {
    const tasks = subtasks.get(run.key) ?? [];
    return isEpicRow(run, tasks) ? (
      <EpicGroup
        key={run.key}
        run={run}
        tasks={tasks}
        selected={selected}
        now={now}
        backlog={backlog}
        onOpen={onOpen}
        onRemove={onRemove}
      />
    ) : (
      <RunRow
        key={run.key}
        run={run}
        selected={run.key === selected}
        now={now}
        backlog={backlog}
        onOpen={onOpen}
        onRemove={onRemove}
      />
    );
  };
  return (
    <LeftPanel
      title="Active runs"
      count={loaded ? tops.length : null}
      onNew={onNew}
      newBlockedBy={newBlockedBy}
      footer={
        <>
          <FooterLink href={runsPage('planned', backlog)} word="Planned" count={planned} />
          <FooterLink href={runsPage('done', backlog)} word="Done" count={done} />
        </>
      }
    >
      {!loaded && !error ? <RowSkeletons /> : null}
      {loaded && tops.length === 0 ? (
        <Typography variant="body2" color="text.secondary" component="div" sx={{ px: 2, pt: 2 }}>
          The selected backlog has no active runs. + New, at the top of this panel, starts one.
        </Typography>
      ) : null}
      {loaded ? (
        <List disablePadding onKeyDown={moveFocus} sx={{ px: 0.5, py: 0.5 }}>
          {tops.map(rowOf)}
        </List>
      ) : null}
      {error ? (
        <Box sx={{ px: 2, pt: 1 }}>
          <Typography variant="body2" color="error">
            {`Runs could not be loaded: ${error}`}
          </Typography>
          <Button size="small" onClick={onRetry} sx={{ mt: 0.5 }}>
            Retry
          </Button>
        </Box>
      ) : null}
    </LeftPanel>
  );
}
