'use client';

import type { ReactElement, ReactNode } from 'react';
import Box from '@mui/material/Box';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';

/**
 * A card of the Stats page: an outlined section with its title, a headline and note, an optional legend and control, and
 * its content. `stacked` puts the content's own children in a column with a 12 px gap.
 */
export function ChartCard({
  title,
  headline,
  note,
  legend,
  action,
  stacked = false,
  children,
}: {
  title: string;
  headline?: ReactNode;
  note?: ReactNode;
  legend?: ReactNode;
  action?: ReactNode;
  stacked?: boolean;
  children: ReactNode;
}): ReactElement {
  return (
    <Paper
      variant="outlined"
      component="section"
      aria-label={title}
      sx={{ p: { xs: 2, md: 2.5 }, height: '100%', display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }}
    >
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 2 }}>
        <Box sx={{ flex: '1 1 auto', minWidth: 0 }}>
          <Typography variant="subtitle2" color="text.primary" sx={{ fontWeight: 600 }}>
            {title}
          </Typography>
          {headline ? (
            <Typography sx={{ fontSize: 26, fontWeight: 600, letterSpacing: '-0.02em', lineHeight: 1.25 }}>
              {headline}
            </Typography>
          ) : null}
          {note ? (
            <Typography variant="body2" color="text.secondary">
              {note}
            </Typography>
          ) : null}
        </Box>
        {action}
      </Box>
      {legend}
      <Box sx={{ flex: 1, minWidth: 0, ...(stacked && { display: 'flex', flexDirection: 'column', gap: 1.5 }) }}>
        {children}
      </Box>
    </Paper>
  );
}
