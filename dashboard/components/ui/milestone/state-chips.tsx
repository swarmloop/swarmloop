import type { ReactElement, ReactNode } from 'react';
import type { OverviewScope } from '@contract/api';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import { alpha, type Theme } from '@mui/material/styles';
import { mainWords, stateWords } from '../progress/scope-words';
import { spanWords } from '../../../lib/format/format';
import { useNow } from '../../../lib/format/use-now';
import { toneColor } from '../status/tone-color';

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

/** The state chip's dot, background and words: blocked and waits come first, then Paused, else moving. */
function stateChip(scope: OverviewScope): {
  dot: string;
  background: string | ((theme: Theme) => string);
  words: string;
} {
  if (scope.paused && scope.state.kind === 'moving') {
    const dot = toneColor('neutral');
    return { dot, background: `color-mix(in srgb, ${dot} 16%, transparent)`, words: 'Paused' };
  }
  const color = { moving: 'success', waits: 'warning', blocked: 'error' }[scope.state.kind] as
    'success' | 'warning' | 'error';
  return {
    dot: `${color}.main`,
    background: (theme: Theme) => alpha(theme.palette[color].main, 0.16),
    words: stateWords(scope.state),
  };
}

/** Three chips: the state in words, the time since the last merge, and the repositories' main. */
export function StateChips({ scope }: { scope: OverviewScope }): ReactElement {
  const now = useNow();
  const state = stateChip(scope);
  const mainColor = scope.main.red.length > 0 ? 'error.main' : 'success.main';
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
      <Chip
        label={
          <>
            <Dot color={state.dot} />
            {state.words}
          </>
        }
        sx={{
          ...CHIP_SX,
          color: 'text.primary',
          fontWeight: 500,
          bgcolor: state.background,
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
