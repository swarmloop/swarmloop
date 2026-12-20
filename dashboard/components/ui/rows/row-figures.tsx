import type { ReactElement } from 'react';
import Typography from '@mui/material/Typography';

const FIGURE = { textAlign: 'right', whiteSpace: 'nowrap' } as const;

/** The right-hand figures of a row: the time in the text font, then the money in the mono font and the secondary colour; each only when given. */
export function RowFigures({ time, money }: { time?: string; money?: string }): ReactElement {
  return (
    <>
      {time === undefined ? null : (
        <Typography
          component="span"
          variant="body2"
          sx={{ ...FIGURE, minWidth: { md: 72 }, fontVariantNumeric: 'tabular-nums' }}
        >
          {time}
        </Typography>
      )}
      {money === undefined ? null : (
        <Typography
          component="span"
          variant="body2"
          sx={{ ...FIGURE, minWidth: { md: 64 }, fontFamily: 'var(--font-mono)', color: 'secondary.main' }}
        >
          {money}
        </Typography>
      )}
    </>
  );
}
