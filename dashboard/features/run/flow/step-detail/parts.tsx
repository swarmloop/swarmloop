import type { ReactElement, ReactNode } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Skeleton from '@mui/material/Skeleton';
import Typography from '@mui/material/Typography';

/** The error of reading the step, with a button to read it again. */
export function StepLoadError({ error, retry }: { error: string; retry: () => void }): ReactElement {
  return (
    <Box sx={{ mt: 3, display: 'flex', alignItems: 'center', gap: 2 }}>
      <Typography color="error">{error}</Typography>
      <Button size="small" variant="outlined" onClick={retry}>
        Retry
      </Button>
    </Box>
  );
}

export function StepLoading(): ReactElement {
  return <Skeleton variant="rounded" height={240} aria-label="Loading the step" sx={{ mt: 3 }} />;
}

export function EventsError({ text }: { text: string }): ReactElement {
  return (
    <Typography color="error" sx={{ mt: 2 }}>
      {text}
    </Typography>
  );
}

/** Calls `onTop` when something inside is scrolled to its top: the stored log then reads the part before it. */
export function LoadEarlier({ onTop, children }: { onTop: () => void; children: ReactNode }): ReactElement {
  return (
    <Box
      onScrollCapture={(event) => {
        if (event.target instanceof HTMLElement && event.target.scrollTop === 0) {
          onTop();
        }
      }}
    >
      {children}
    </Box>
  );
}
