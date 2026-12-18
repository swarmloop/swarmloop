'use client';

import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import type { Part, PartCounts } from '@contract/views/run-list';
import { PART_WORDS } from './empty-part';
import type { RunsView, RunsWords } from './view-words';

const NEWEST_FIRST: readonly Part[] = ['done', 'all'];
const BUTTON_SX = { minHeight: { xs: 40, md: 32 }, borderRadius: 4, px: 2, whiteSpace: 'nowrap' } as const;

/** Under the table: the part's count in words and Newer and Older by the server's cursors. */
export function Pager({
  view,
  counts,
  previous,
  next,
  onChange,
}: {
  view: RunsView;
  counts: PartCounts;
  previous: string | null;
  next: string | null;
  onChange: (words: RunsWords) => void;
}): ReactElement {
  const order = NEWEST_FIRST.includes(view.part) ? ', newest first' : '';
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}>
      <Typography variant="body2" color="text.secondary">
        <Box component="span" sx={{ fontFamily: 'var(--font-mono)', fontWeight: 600, color: 'text.primary' }}>
          {counts[view.part]}
        </Box>
        {` ${PART_WORDS[view.part]}${order}`}
      </Typography>
      <Box sx={{ display: 'flex', gap: 1 }}>
        <Button
          variant="outlined"
          disabled={previous === null}
          onClick={() => onChange({ from: previous })}
          sx={BUTTON_SX}
        >
          <span aria-hidden>←&nbsp;</span>Newer
        </Button>
        <Button variant="outlined" disabled={next === null} onClick={() => onChange({ from: next })} sx={BUTTON_SX}>
          Older<span aria-hidden>&nbsp;→</span>
        </Button>
      </Box>
    </Box>
  );
}
