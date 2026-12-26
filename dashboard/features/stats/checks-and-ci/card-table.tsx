import type { ReactElement, ReactNode } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import type { SxProps, Theme } from '@mui/material/styles';

export const MONO = 'var(--font-mono)';

/** The title of a card and the one sentence that says what it shows. */
export function CardHead({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    <Box sx={{ mb: 2 }}>
      <Typography component="h2" variant="subtitle1" sx={{ fontWeight: 600 }}>
        {title}
      </Typography>
      <Typography variant="body2" color="text.secondary">
        {children}
      </Typography>
    </Box>
  );
}

/** A table that scrolls sideways inside its card when the screen is narrower than it. */
export function ScrollTable({ label, children }: { label: string; children: ReactNode }): ReactElement {
  return (
    <Box sx={{ overflowX: 'auto' }}>
      <Box
        component="table"
        aria-label={label}
        sx={{ width: '100%', minWidth: 560, borderCollapse: 'collapse', textAlign: 'left' }}
      >
        {children}
      </Box>
    </Box>
  );
}

/** A column heading: the name and, below it, an optional second line. */
export function Th({ name, note }: { name: string; note?: string }): ReactElement {
  return (
    <Box
      component="th"
      scope="col"
      sx={{ py: 1, pr: 2, fontWeight: 400, fontSize: 12, color: 'text.secondary', verticalAlign: 'bottom' }}
    >
      {name}
      {note ? (
        <Box component="span" sx={{ display: 'block' }}>
          {note}
        </Box>
      ) : null}
    </Box>
  );
}

/** A cell of a body row. */
export function Td({ children, sx }: { children: ReactNode; sx?: SxProps<Theme> }): ReactElement {
  return (
    <Box
      component="td"
      sx={{ py: 1, pr: 2, fontSize: 14, borderTop: 1, borderColor: 'divider', verticalAlign: 'middle', ...sx }}
    >
      {children}
    </Box>
  );
}
