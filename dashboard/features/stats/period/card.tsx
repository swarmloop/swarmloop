'use client';

import type { ReactElement, ReactNode } from 'react';
import Box from '@mui/material/Box';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';

/**
 * A card of the Stats page: an outlined section with its title, an optional legend and control, and its content in a
 * column with a 12 px gap.
 */
export function ChartCard({
  title,
  legend,
  action,
  children,
}: {
  title: string;
  legend?: ReactNode;
  action?: ReactNode;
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
        </Box>
        {action}
      </Box>
      {legend}
      <Box sx={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1.5 }}>{children}</Box>
    </Paper>
  );
}
