import type { ReactElement } from 'react';
import Typography from '@mui/material/Typography';

const FIGURE = { fontFamily: 'var(--font-mono)', textAlign: 'right', whiteSpace: 'nowrap' } as const;

/** The right-hand figures of a row in the mono font: the time, then the money in the secondary colour; each only when given. */
export function RowFigures({ time, money }: { time?: string; money?: string }): ReactElement {
  return (
    <>
      {time === undefined ? null : (
        <Typography component="span" variant="caption" sx={{ ...FIGURE, minWidth: { md: 72 } }}>
          {time}
        </Typography>
      )}
      {money === undefined ? null : (
        <Typography
          component="span"
          variant="caption"
          sx={{ ...FIGURE, minWidth: { md: 64 }, color: 'secondary.main' }}
        >
          {money}
        </Typography>
      )}
    </>
  );
}
