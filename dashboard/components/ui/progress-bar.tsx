import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import type { StepProgress } from '@contract/views/run-progress';

const SEGMENTS = [
  { key: 'done', color: 'success.main' },
  { key: 'running', color: 'info.main' },
  { key: 'waiting', color: 'action.disabled' },
  { key: 'blocked', color: 'error.main' },
] as const;

const HEIGHT = { regular: 10, thin: 3 } as const;

/** One bar of done, running, waiting and blocked parts, whatever their number. */
export function ProgressBar({
  counts,
  label,
  size = 'regular',
}: {
  counts: StepProgress;
  /** The words a screen reader says for the bar. */
  label: string;
  size?: keyof typeof HEIGHT;
}): ReactElement {
  return (
    <Box
      role="img"
      aria-label={label}
      sx={{ display: 'flex', height: HEIGHT[size], borderRadius: 1, overflow: 'hidden', bgcolor: 'action.hover' }}
    >
      {SEGMENTS.map(({ key, color }) => (
        <Box key={key} data-segment={key} sx={{ flex: counts[key], bgcolor: color }} />
      ))}
    </Box>
  );
}
