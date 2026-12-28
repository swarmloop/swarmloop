'use client';

import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';

export interface BarRow {
  name: string;
  value: number;
  /** The value as the row shows it. */
  label: string;
  /** Muted text after the name, on the same line: `most by Checks, 217`. */
  note?: string;
  /** Muted text after the value: the row's share of its list. */
  share?: string;
}

/** Ranked horizontal bars, one row for every item of the list, each bar scaled to the largest value. */
export function BarList({ rows, color, empty }: { rows: BarRow[]; color: string; empty: string }): ReactElement {
  if (rows.length === 0) {
    return (
      <Typography variant="body2" color="text.secondary">
        {empty}
      </Typography>
    );
  }
  const max = Math.max(...rows.map((row) => row.value), 1e-9);
  return (
    <Box
      component="ul"
      sx={{ listStyle: 'none', m: 0, p: 0, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 0.5 }}
    >
      {rows.map((row) => (
        <Box
          component="li"
          key={row.name}
          aria-label={[`${row.name}: ${row.label}`, row.share, row.note].filter(Boolean).join(', ')}
          sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, py: 0.75, minWidth: 0, justifyContent: 'center' }}
        >
          <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1.5, minWidth: 0 }}>
            <Box sx={{ flex: 1, minWidth: 0, display: 'flex', flexWrap: 'wrap', columnGap: 1, alignItems: 'baseline' }}>
              <Typography
                component="span"
                title={row.name}
                sx={{ fontSize: 12.5, color: 'text.secondary', overflowWrap: 'anywhere' }}
              >
                {row.name}
              </Typography>
              {row.note ? (
                <Typography component="span" sx={{ fontSize: 12, color: 'text.secondary', opacity: 0.8 }}>
                  {row.note}
                </Typography>
              ) : null}
            </Box>
            <Typography
              component="span"
              sx={{
                fontFamily: 'var(--font-mono)',
                fontSize: 13,
                fontWeight: 600,
                fontVariantNumeric: 'tabular-nums',
                textAlign: 'right',
                whiteSpace: 'nowrap',
              }}
            >
              {row.label}
            </Typography>
            {row.share ? (
              <Typography
                component="span"
                sx={{ fontSize: 12, color: 'text.secondary', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}
              >
                {row.share}
              </Typography>
            ) : null}
          </Box>
          <Box sx={{ height: 6, borderRadius: '3px', bgcolor: 'action.hover' }}>
            <Box
              sx={{
                height: '100%',
                width: `${Math.max((row.value / max) * 100, row.value > 0 ? 1.5 : 0)}%`,
                bgcolor: color,
                borderRadius: '0 3px 3px 0',
                transition: 'width 300ms ease',
              }}
            />
          </Box>
        </Box>
      ))}
    </Box>
  );
}
