'use client';

import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import type { Part } from '@contract/views/run-list';
import type { RunsView, RunsWords } from './view-words';

/** What each part is called after its count and in the empty text. */
export const PART_WORDS: Record<Part, string> = {
  active: 'active',
  'needs-you': 'need you',
  planned: 'planned',
  done: 'done',
  all: 'in all',
};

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
export function EmptyPart({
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
      <Typography>{`No ${PART_WORDS[view.part]} runs match.`}</Typography>
      {other !== null && otherMatches > 0 ? (
        <Button onClick={() => onChange({ show: other })} sx={{ minHeight: { xs: 40, md: 'auto' } }}>
          {`Show ${otherMatches} matching ${otherMatches === 1 ? 'run' : 'runs'} ${PART_WORDS[other]}`}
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
