import type { ReactElement, ReactNode } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';

interface FigureTextProps {
  /** The big figure, set in the mono font. */
  figure: ReactNode;
  /** The words that say what the figure counts, beside it or, when stacked, under it. */
  words?: ReactNode;
  color?: string;
  stacked?: boolean;
  /** Money and counts are mono; a span of time or a count of returns is set in the text font. */
  mono?: boolean;
}

/** A big mono figure with its words: a figure never stands alone. */
export function FigureText({ figure, words, color, stacked = false, mono = true }: FigureTextProps): ReactElement {
  return (
    <Box
      sx={{
        display: 'flex',
        flexWrap: 'wrap',
        flexDirection: stacked ? 'column' : 'row',
        alignItems: stacked ? 'flex-start' : 'baseline',
        columnGap: 2,
      }}
    >
      <Typography
        component="p"
        sx={{
          ...(mono ? { fontFamily: 'var(--font-mono)' } : { letterSpacing: '-0.03em' }),
          fontSize: { xs: '2rem', md: '2.5rem' },
          fontWeight: 500,
          lineHeight: 1.2,
          ...(color === undefined ? {} : { color }),
        }}
      >
        {figure}
      </Typography>
      {words === undefined ? null : (
        <Typography
          variant="body2"
          component="div"
          color={stacked ? 'text.primary' : 'text.secondary'}
          sx={stacked ? { fontWeight: 500, mt: 0.5 } : {}}
        >
          {words}
        </Typography>
      )}
    </Box>
  );
}
