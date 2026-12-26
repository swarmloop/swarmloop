import type { ReactElement, ReactNode } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import type { SxProps, Theme } from '@mui/material/styles';
import { Segments } from '../../../components/ui/progress/segments';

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
export function ScrollTable({
  label,
  compact = false,
  children,
}: {
  label: string;
  /** The table is as wide as its columns, not as its card. */
  compact?: boolean;
  children: ReactNode;
}): ReactElement {
  return (
    <Box sx={{ overflowX: 'auto' }}>
      <Box
        component="table"
        aria-label={label}
        sx={{
          width: compact ? 'auto' : '100%',
          minWidth: compact ? 0 : 560,
          borderCollapse: 'collapse',
          textAlign: 'left',
        }}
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
        <Box component="span" sx={{ display: 'block', whiteSpace: 'nowrap' }}>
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

/**
 * A bar as long as `ms` is of `longest` (of `maxWidth` pixels at most) with its figure right after it. The 24-hour value
 * is the strong one: its bar and figure are in full, a 7-day one is quieter; `color` is a theme colour of a flagged one.
 */
export function BarFigure({
  ms,
  longest,
  maxWidth,
  words,
  strong,
  color,
}: {
  ms: number | null;
  longest: number;
  maxWidth: number;
  words: string;
  strong: boolean;
  color?: string;
}): ReactElement {
  const width = ms === null ? 0 : Math.max(2, Math.min(1, ms / longest) * maxWidth);
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
      <Box sx={{ width, flexShrink: 0, opacity: strong ? 1 : 0.55 }}>
        <Segments
          shape="bar"
          segments={[{ key: 'ran', value: 1, color: color ?? 'text.secondary', label: 'Ran', text: words }]}
        />
      </Box>
      <Box
        component="span"
        sx={{
          fontFamily: MONO,
          fontWeight: strong ? 500 : 400,
          color: color ?? (strong ? 'text.primary' : 'text.secondary'),
        }}
      >
        {words}
      </Box>
    </Box>
  );
}
