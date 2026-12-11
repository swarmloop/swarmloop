'use client';

import type { KeyboardEvent, ReactElement, ReactNode } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Link from '@mui/material/Link';
import List from '@mui/material/List';
import Skeleton from '@mui/material/Skeleton';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import type { RunSummary } from '@contract/api';
import { EpicGroup } from './epics/epic-group';
import type { Part } from '@contract/views/run-list';
import { nested } from '@contract/views/run-list';
import { byDay } from './run-days';
import { LoadMoreRow } from './rows/load-more-row';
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

const OTHER: Record<'active' | 'needs-you' | 'done' | 'planned', { part: Part; word: string; label: string }> = {
  active: { part: 'done', word: 'active', label: 'Done' },
  done: { part: 'active', word: 'done', label: 'Active' },
  planned: { part: 'active', word: 'planned', label: 'Active' },
  'needs-you': { part: 'active', word: 'needs you', label: 'Active' },
};

/** What the list says when no run is shown: nothing in the part, or no match for the search. */
function EmptyText({
  part,
  searching,
  otherMatches,
  onPart,
}: {
  part: Part;
  searching: boolean;
  otherMatches: number;
  onPart: (part: Part) => void;
}): ReactElement {
  if (part === 'all') {
    return <>No run matches</>;
  }
  const other = OTHER[part];
  if (!searching) {
    return part === 'active' ? (
      <>
        Nothing in progress{' '}
        <Link component="button" type="button" variant="body2" onClick={() => onPart('done')}>
          Show done runs
        </Link>
      </>
    ) : (
      <>{part === 'planned' ? 'No planned runs.' : 'Nothing done yet'}</>
    );
  }
  const line = `No ${part} run matches`;
  return otherMatches > 0 ? (
    <Link component="button" type="button" variant="body2" onClick={() => onPart(other.part)}>
      {`${line} · ${otherMatches} in ${other.label}`}
    </Link>
  ) : (
    <>{line}</>
  );
}

export function RunList({
  query,
  onQuery,
  onCommit,
  visible,
  part,
  otherMatches,
  total,
  next,
  onLoadMore,
  onPart,
  control,
  selected,
  now,
  loaded,
  error,
  onRetry,
  onOpen,
  onRemove,
}: {
  query: string;
  onQuery: (query: string) => void;
  /** Called on Enter and when the field loses focus: the text is final. */
  onCommit?: () => void;
  visible: RunSummary[];
  part: Part;
  otherMatches: number;
  /** The number of runs in the list, whatever part and filter: 0 says there are no runs at all. */
  total: number;
  /** The cursor of the next page, or null when the part is whole. */
  next: string | null;
  onLoadMore: () => void;
  onPart: (part: Part) => void;
  control?: ReactNode;
  selected: string;
  now: number;
  /** False until the first runs list arrived; the list shows placeholders, never the empty text. */
  loaded: boolean;
  error: string | null;
  onRetry: () => void;
  onOpen: (key: string) => void;
  onRemove: (run: RunSummary) => void;
}): ReactElement {
  const { tops, children } = nested(visible);
  return (
    <Box sx={{ flex: 1, overflow: 'auto' }}>
      <Box sx={{ px: 1.5, pt: 1 }}>
        <TextField
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') onCommit?.();
          }}
          onBlur={onCommit}
          placeholder="Filter runs"
          size="small"
          fullWidth
        />
        {control ? <Box sx={{ pt: 1 }}>{control}</Box> : null}
      </Box>
      {!loaded && !error ? <RowSkeletons /> : null}
      {loaded && visible.length === 0 ? (
        <Typography variant="body2" color="text.secondary" component="div" sx={{ px: 2, pt: 2 }}>
          {total === 0 ? (
            'No runs yet.'
          ) : (
            <EmptyText part={part} searching={query.trim() !== ''} otherMatches={otherMatches} onPart={onPart} />
          )}
        </Typography>
      ) : null}
      <Box onKeyDown={moveFocus} sx={{ px: 0.5, py: 0.5 }}>
        {byDay(tops, now).map((day) => (
          <Box component="section" key={day.label} aria-label={day.label}>
            <Typography variant="overline" color="text.secondary" sx={{ px: 1, display: 'block', lineHeight: 2 }}>
              {day.label}
            </Typography>
            <List disablePadding>
              {day.runs.map((run) => {
                const tasks = children.get(run.key) ?? [];
                return tasks.length > 0 ? (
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
                  <RunRow
                    key={run.key}
                    run={run}
                    selected={run.key === selected}
                    now={now}
                    onOpen={onOpen}
                    onRemove={onRemove}
                  />
                );
              })}
            </List>
          </Box>
        ))}
      </Box>
      {next !== null ? <LoadMoreRow onLoadMore={onLoadMore} /> : null}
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
  );
}
