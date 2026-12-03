'use client';

import type { ReactElement } from 'react';
import Typography from '@mui/material/Typography';
import type { MainAtStart } from '@contract/api';

const SAID: Record<MainAtStart['state'], string> = {
  green: 'was green at the start',
  pending: 'had CI running at the start',
  red: 'was red at the start',
  none: 'had no CI at the start',
  unreadable: 'could not be read at the start',
};

/** One line per repository: what its main was when the run started. Nothing for a run that has no reading. */
export function MainAtStartLines({ mains }: { mains: MainAtStart[] | undefined }): ReactElement | null {
  if (!mains?.length) return null;
  return (
    <>
      {mains.map(({ repository, state }) => (
        <Typography key={repository} variant="body2" color="text.secondary" sx={{ flexBasis: '100%' }}>
          main of {repository} {SAID[state]}
        </Typography>
      ))}
    </>
  );
}
