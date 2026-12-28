'use client';

import { Fragment, useState, type KeyboardEvent, type ReactElement } from 'react';
import Box from '@mui/material/Box';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';

export interface BarRow {
  name: string;
  value: number;
  /** The value as the row shows it. */
  label: string;
  /** What the tooltip adds: counts, tokens. */
  detail?: string;
  /** Muted text after the name, on the same line: `most by Checks, 217`. */
  note?: string;
  /** Muted text after the value: the row's share of its list. */
  share?: string;
  /** What the bar opens to on a click on its row: smaller rows under it, as name and value. Closed at first. */
  parts?: { name: string; label: string }[];
}

/** Ranked horizontal bars, one row for every item of the list, each bar scaled to the largest value. */
export function BarList({ rows, color, empty }: { rows: BarRow[]; color: string; empty: string }): ReactElement {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (name: string): void =>
    setOpen((now) => {
      const next = new Set(now);
      if (!next.delete(name)) {
        next.add(name);
      }
      return next;
    });
  const press = (event: KeyboardEvent, name: string): void => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      toggle(name);
    }
  };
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
        <Fragment key={row.name}>
          <Tooltip title={row.detail ?? ''} placement="top" arrow disableInteractive>
            <Box
              component="li"
              tabIndex={0}
              aria-label={[`${row.name}: ${row.label}`, row.share, row.note, row.detail].filter(Boolean).join(', ')}
              aria-expanded={row.parts ? open.has(row.name) : undefined}
              onClick={row.parts ? () => toggle(row.name) : undefined}
              onKeyDown={row.parts ? (event) => press(event, row.name) : undefined}
              sx={{
                display: 'flex',
                flexDirection: 'column',
                gap: 0.5,
                py: 0.75,
                px: 0.75,
                mx: -0.75,
                minHeight: row.parts ? { xs: 40, md: 'auto' } : undefined,
                justifyContent: 'center',
                cursor: row.parts ? 'pointer' : undefined,
                borderRadius: 1,
                outline: 'none',
                '&:hover, &:focus-visible': { bgcolor: 'action.hover' },
                '&:hover .bar, &:focus-visible .bar': { filter: 'brightness(1.12)' },
              }}
            >
              <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1.5, minWidth: 0 }}>
                <Box
                  sx={{ flex: 1, minWidth: 0, display: 'flex', flexWrap: 'wrap', columnGap: 1, alignItems: 'baseline' }}
                >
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
                    sx={{
                      fontSize: 12,
                      color: 'text.secondary',
                      fontVariantNumeric: 'tabular-nums',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {row.share}
                  </Typography>
                ) : null}
              </Box>
              <Box sx={{ height: 6, borderRadius: '3px', bgcolor: 'action.hover' }}>
                <Box
                  className="bar"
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
          </Tooltip>
          {row.parts && open.has(row.name) ? (
            <Box component="li" sx={{ listStyle: 'none', pl: 1.5, mt: -0.25 }}>
              {row.parts.map((part) => (
                <Box key={part.name} sx={{ display: 'flex', justifyContent: 'space-between', gap: 1.5, fontSize: 12 }}>
                  <Typography noWrap title={part.name} sx={{ fontSize: 12, color: 'text.secondary', minWidth: 0 }}>
                    {part.name}
                  </Typography>
                  <Typography sx={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>{part.label}</Typography>
                </Box>
              ))}
            </Box>
          ) : null}
        </Fragment>
      ))}
    </Box>
  );
}
