import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Skeleton from '@mui/material/Skeleton';

const ROWS = 4;

/** The layout of the board while the backlog loads: one group header and a few rows of skeletons. */
export function BoardPlaceholder(): ReactElement {
  return (
    <Box aria-busy="true" aria-label="Loading the board" role="status" sx={{ display: 'grid', gap: 0.5, minWidth: 0 }}>
      <Skeleton variant="rectangular" height={40} />
      {Array.from({ length: ROWS }, (_, index) => (
        <Skeleton key={index} variant="rectangular" height={40} />
      ))}
    </Box>
  );
}
