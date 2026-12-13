'use client';

import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import type { Part, PartCounts } from '@contract/views/run-list';
import type { RunsView, RunsWords } from './view-words';

const WORDS: Record<Part, string> = {
  active: 'active',
  'needs-you': 'need you',
  planned: 'planned',
  done: 'done',
  all: 'in all',
};
const NEWEST_FIRST: readonly Part[] = ['done', 'all'];

/** The part a search is offered when its own part has no match; `all` offers none. */
const OTHER: Record<Part, Part | null> = {
  active: 'done',
  'needs-you': 'active',
  planned: 'active',
  done: 'active',
  all: null,
};

const CLEARED: RunsWords = { filter: null, backlog: null, outcome: null, ended: null };

function hasNarrowing(view: RunsView): boolean {
  return view.q !== '' || view.backlog !== '' || view.outcome !== null || view.ended !== null;
}

/** What an empty part says is empty and what to do about it. */
function EmptyPart({
  view,
  otherMatches,
  onChange,
}: {
  view: RunsView;
  otherMatches: number;
  onChange: (words: RunsWords) => void;
}): ReactElement {
  const other = OTHER[view.part];
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, alignItems: 'flex-start', p: 2 }}>
      <Typography>{`No ${WORDS[view.part]} runs match.`}</Typography>
      {other !== null && otherMatches > 0 ? (
        <Button onClick={() => onChange({ show: other })} sx={{ minHeight: { xs: 40, md: 'auto' } }}>
          {`Show ${otherMatches} matching ${otherMatches === 1 ? 'run' : 'runs'} ${WORDS[other]}`}
        </Button>
      ) : null}
      {hasNarrowing(view) ? (
        <Button onClick={() => onChange(CLEARED)} sx={{ minHeight: { xs: 40, md: 'auto' } }}>
          Clear the search and filters
        </Button>
      ) : null}
    </Box>
  );
}

/** The footer of the list: the part's count in words and Newer and Older by the server's cursors; or the empty part. */
export function Pager({
  view,
  counts,
  empty,
  otherMatches,
  previous,
  next,
  onChange,
}: {
  view: RunsView;
  counts: PartCounts;
  empty: boolean;
  otherMatches: number;
  previous: string | null;
  next: string | null;
  onChange: (words: RunsWords) => void;
}): ReactElement {
  const order = NEWEST_FIRST.includes(view.part) ? ', newest first' : '';
  return (
    <>
      {empty ? <EmptyPart view={view} otherMatches={otherMatches} onChange={onChange} /> : null}
      <Box
        sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap', p: 1 }}
      >
        <Typography variant="body2" color="text.secondary" sx={{ fontFamily: 'var(--font-mono)' }}>
          {`${counts[view.part]} ${WORDS[view.part]}${order}`}
        </Typography>
        <Box sx={{ display: 'flex', gap: 1 }}>
          <Button
            disabled={previous === null}
            onClick={() => onChange({ from: previous })}
            sx={{ minHeight: { xs: 40, md: 'auto' } }}
          >
            Newer
          </Button>
          <Button
            disabled={next === null}
            onClick={() => onChange({ from: next })}
            sx={{ minHeight: { xs: 40, md: 'auto' } }}
          >
            Older
          </Button>
        </Box>
      </Box>
    </>
  );
}
