import type { ReactElement } from 'react';
import type { OverviewMain, OverviewScope, OverviewState } from '@contract/api';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import { duration } from '../../../lib/format/format';

function stateWords(state: OverviewState): string {
  if (state.kind === 'moving') return 'All moving · nothing waits for you';
  if (state.kind === 'waits') return `${state.count} waits for you`;
  return `Blocked · ${state.why}`;
}

function mergeWords(sinceMergeMs: number | null): string {
  return sinceMergeMs === null ? 'no merge yet' : `last merge ${duration(sinceMergeMs)} ago`;
}

function mainWords(main: OverviewMain): string {
  if (main.red.length > 0) return `main red in ${main.red.join(', ')}`;
  return main.green > 0 ? 'main green' : 'main not checked yet';
}

/** Three chips: the state in words, the time since the last merge, and the repositories' main. */
export function StateChips({ scope }: { scope: OverviewScope }): ReactElement {
  const color = { moving: 'success', waits: 'warning', blocked: 'error' }[scope.state.kind] as
    'success' | 'warning' | 'error';
  const chipSx = { height: 'auto', maxWidth: '100%', '& .MuiChip-label': { whiteSpace: 'normal', py: 0.5 } };
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
      <Chip label={stateWords(scope.state)} color={color} variant="outlined" sx={chipSx} />
      <Chip label={mergeWords(scope.sinceMergeMs)} variant="outlined" sx={chipSx} />
      <Chip
        label={mainWords(scope.main)}
        color={scope.main.red.length > 0 ? 'error' : 'default'}
        variant="outlined"
        sx={chipSx}
      />
    </Box>
  );
}
