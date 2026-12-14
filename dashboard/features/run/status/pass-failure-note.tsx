import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import { when } from '../../../lib/format/format';
import type { LastPassFailure } from '@contract/views/run-summary';

const MONO = 'var(--font-mono)';

/** The failure of a waiting run's last pass: since when, the first line of the error and its id. */
export function PassFailureNote({ failure }: { failure: LastPassFailure | null }): ReactElement | null {
  if (!failure) return null;
  const tail = `(${failure.errorId})`;
  const text = failure.message.endsWith(tail) ? failure.message.slice(0, -tail.length).trimEnd() : failure.message;
  return (
    <Box sx={{ color: 'error.main', fontSize: 12, overflowWrap: 'anywhere' }}>
      Last pass failed since{' '}
      <Box component="span" sx={{ fontFamily: MONO }}>
        {when(failure.since)}
      </Box>
      : {text}{' '}
      <Box component="span" sx={{ fontFamily: MONO }}>
        {failure.errorId}
      </Box>
    </Box>
  );
}
