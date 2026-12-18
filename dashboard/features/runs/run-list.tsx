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
import { needsYou, nested } from '@contract/views/run-list';
import type { PartCounts } from '@contract/views/run-list';
import { RunRow } from './rows/run-row';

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

/** The Runs page on one part. */
function runsPage(show: 'all' | 'planned' | 'done'): Route {
  return `/runs?show=${show}` as Route;
}

function Section({
  title,
  count,
  color,
  children,
}: {
  title: string;
  count: number;
  color: string;
  children: ReactElement[];
}): ReactElement | null {
  if (children.length === 0) {
    return null;
  }
  return (
    <Box component="section" aria-label={title}>
      <Typography variant="overline" sx={{ color, px: 1, display: 'block', lineHeight: 2 }}>
        {`${title} ${count}`}
      </Typography>
      <List disablePadding>{children}</List>
    </Box>
  );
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

/** The active runs: those that need you first, then those that work, with the Planned and Done counts below. */
export function RunList({
  runs,
  counts,
  selected,
  now,
  loaded,
  error,
  onRetry,
  onOpen,
  onRemove,
}: {
  runs: RunSummary[];
  counts: PartCounts;
  selected: string;
  now: number;
  /** False until the first runs list arrived; the list shows placeholders, never the empty text. */
  loaded: boolean;
  error: string | null;
  onRetry: () => void;
  onOpen: (key: string) => void;
  onRemove: (run: RunSummary) => void;
}): ReactElement {
  const { tops, children } = nested(runs);
  const rowOf = (run: RunSummary): ReactElement => {
    const tasks = children.get(run.key) ?? [];
    return isEpicRow(run, tasks) ? (
      <EpicGroup
        key={run.key}
        run={run}
        tasks={tasks}
        selected={selected}
        now={now}
        onOpen={onOpen}
        onRemove={onRemove}
      />
    ) : (
      <RunRow key={run.key} run={run} selected={run.key === selected} now={now} onOpen={onOpen} onRemove={onRemove} />
    );
  };
  return (
    <Box sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <Box sx={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
      <Box sx={{ px: 2, pt: 2, display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}>
        <Typography variant="subtitle2" component="h2" sx={{ fontWeight: 600 }}>
          Active runs
          {loaded ? (
            <>
              {' '}
              <Box component="span" sx={{ fontFamily: 'var(--font-mono)', fontWeight: 400, color: 'text.secondary' }}>
                {counts.active}
              </Box>
            </>
          ) : null}
        </Typography>
        <MuiLink component={Link} prefetch={false} href={runsPage('all')} variant="body2">
          All runs →
        </MuiLink>
      </Box>
      {!loaded && !error ? <RowSkeletons /> : null}
      {loaded && tops.length === 0 ? (
        <Typography variant="body2" color="text.secondary" component="div" sx={{ px: 2, pt: 2 }}>
          Nothing running{' '}
          <MuiLink component={Link} prefetch={false} href={runsPage('done')} variant="body2">
            Show done runs
          </MuiLink>
        </Typography>
      ) : null}
      {loaded ? (
        <Box onKeyDown={moveFocus} sx={{ px: 0.5, py: 0.5 }}>
          <Section title="Needs you" count={counts['needs-you']} color="error.main">
            {tops.filter(needsYou).map(rowOf)}
          </Section>
          <Section title="Working" count={counts.working} color="text.secondary">
            {tops.filter((run) => !needsYou(run)).map(rowOf)}
          </Section>
        </Box>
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
      </Box>
      <Box sx={{ px: 2, py: 1.5, display: 'flex', gap: 2, borderTop: 1, borderColor: 'divider' }}>
        <FooterLink href={runsPage('planned')} word="Planned" count={loaded ? counts.planned : null} />
        <FooterLink href={runsPage('done')} word="Done" count={loaded ? counts.done : null} />
      </Box>
    </Box>
  );
}
