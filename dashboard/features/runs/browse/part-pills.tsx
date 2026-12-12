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
    <Box role="group" aria-label="Part" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
      {PARTS.map(({ part: own, label }) => (
        <Chip
          key={own}
          clickable
          color={own === part ? 'primary' : 'default'}
          variant={own === part ? 'filled' : 'outlined'}
          aria-pressed={own === part}
          onClick={() => onPick(own)}
          sx={{ minHeight: { xs: 40, md: 32 } }}
          label={
            <>
              {label}{' '}
              <Box component="span" sx={{ fontFamily: 'var(--font-mono)' }}>
                {counts[own]}
              </Box>
            </>
          }
        />
      ))}
    </Box>
  );
}
