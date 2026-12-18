'use client';

import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import type { Part, PartCounts } from '@contract/views/run-list';

const PARTS: { part: Part; label: string }[] = [
  { part: 'active', label: 'Active' },
  { part: 'needs-you', label: 'Needs you' },
  { part: 'planned', label: 'Planned' },
  { part: 'done', label: 'Done' },
  { part: 'all', label: 'All' },
];

/** The parts of the list as pills with the server's counts; the shown part is filled. */
export function PartPills({
  part,
  counts,
  onPick,
}: {
  part: Part;
  counts: PartCounts;
  onPick: (part: Part) => void;
}): ReactElement {
  return (
    <Box role="group" aria-label="Part" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.25 }}>
      {PARTS.map(({ part: own, label }) => {
        const shown = own === part;
        return (
          <Chip
            key={own}
            clickable
            variant="outlined"
            aria-pressed={shown}
            onClick={() => onPick(own)}
            sx={{
              height: { xs: 40, md: 34 },
              borderRadius: 4,
              fontSize: 14,
              color: 'text.primary',
              ...(shown ? { bgcolor: 'action.selected', '&:hover': { bgcolor: 'action.selected' } } : {}),
            }}
            label={
              <>
                {label}{' '}
                <Box component="span" sx={{ fontFamily: 'var(--font-mono)', color: 'text.secondary' }}>
                  {counts[own]}
                </Box>
              </>
            }
          />
        );
      })}
    </Box>
  );
}
