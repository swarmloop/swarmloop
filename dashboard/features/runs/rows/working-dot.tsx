import type { ReactElement } from 'react';
import Box from '@mui/material/Box';

/** The small blue dot of a run that is working; it pulses unless the person asked for less motion. */
export function WorkingDot({ label }: { label: string }): ReactElement {
  return (
    <Box
      role="img"
      aria-label={label}
      data-testid="working-dot"
      sx={{
        width: 8,
        height: 8,
        m: '4px',
        borderRadius: '50%',
        bgcolor: 'info.main',
        flexShrink: 0,
        animation: 'swarmloop-pulse 1.6s ease-in-out infinite',
        '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
      }}
    />
  );
}
