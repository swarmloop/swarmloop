import type { ReactElement } from 'react';
import type { OverviewScope } from '@contract/api';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import { mainWords, stateWords } from '../../../components/ui/progress/scope-words';
import { duration } from '../../../lib/format/format';

function mergeWords(sinceMergeMs: number | null): string {
  return sinceMergeMs === null ? 'no merge yet' : `last merge ${duration(sinceMergeMs)} ago`;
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
