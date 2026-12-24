import type { ReactElement, ReactNode } from 'react';
import type { OverviewScope } from '@contract/api';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import { alpha } from '@mui/material/styles';
import { mainWords, stateWords } from '../progress/scope-words';
import { spanWords } from '../../../lib/format/format';
import { useNow } from '../../../lib/format/use-now';

const CHIP_SX = {
  height: 'auto',
  maxWidth: '100%',
  fontSize: '0.875rem',
  '& .MuiChip-label': { whiteSpace: 'normal', py: 0.75, px: 1.5 },
} as const;

function Dot({ color }: { color: string }): ReactElement {
  return (
    <Box
      component="span"
      aria-hidden
      sx={{ display: 'inline-block', width: 8, height: 8, mr: 1, borderRadius: '50%', bgcolor: color }}
    />
  );
}

function mergeWords(lastMergeAt: string | null, now: number): ReactNode {
  if (lastMergeAt === null) return 'no merge yet';
  return (
    <>
      {'last merge '}
      <Box component="strong" sx={{ fontWeight: 500, color: 'text.primary', mx: 0.5 }}>
        {spanWords(Math.max(0, now - Date.parse(lastMergeAt)))}
      </Box>
      {' ago'}
    </>
  );
}

/** Three chips: the state in words, the time since the last merge, and the repositories' main. */
export function StateChips({ scope }: { scope: OverviewScope }): ReactElement {
  const now = useNow();
  const color = { moving: 'success', waits: 'warning', blocked: 'error' }[scope.state.kind] as
    'success' | 'warning' | 'error';
  const mainColor = scope.main.red.length > 0 ? 'error.main' : scope.main.green > 0 ? 'success.main' : 'text.secondary';
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
      <Chip
        label={
          <>
            <Dot color={`${color}.main`} />
            {stateWords(scope.state)}
          </>
        }
        sx={{
          ...CHIP_SX,
          color: 'text.primary',
          fontWeight: 500,
          bgcolor: (theme) => alpha(theme.palette[color].main, 0.16),
        }}
      />
      <Chip label={mergeWords(scope.lastMergeAt, now)} variant="outlined" sx={CHIP_SX} />
      <Chip
        label={
          <>
            <Dot color={mainColor} />
            {mainWords(scope.main)}
          </>
        }
        variant="outlined"
        sx={CHIP_SX}
      />
    </Box>
  );
}
