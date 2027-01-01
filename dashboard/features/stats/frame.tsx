'use client';

import type { ReactElement, ReactNode } from 'react';
import Box from '@mui/material/Box';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import Typography from '@mui/material/Typography';
import { useViewUrl } from '../../lib/view-url';
import { statsChecksPath, statsPath, statsTabOf } from '../../lib/view-paths';

/** A tab reads quiet and regular; the open one reads in the primary colour at a medium weight. */
const TAB_SX = {
  color: 'text.secondary',
  fontWeight: 400,
  '&.Mui-selected': { color: 'primary.main', fontWeight: 500 },
};

const LABELS = { overview: 'Overview', checks: 'Checks and CI' } as const;

/** The Statistics heading and its two tabs, a path each (`/stats` and `/stats/checks`); the open tab's page is its child. */
export function StatsFrame({ children }: { children: ReactNode }): ReactElement {
  const { pathname, go } = useViewUrl();
  const tab = statsTabOf(pathname);
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3, maxWidth: 1480 }}>
      <Typography variant="h5" component="h1">
        Statistics
      </Typography>
      <Tabs
        value={tab}
        aria-label="Statistics tabs"
        sx={{ borderBottom: 1, borderColor: 'divider' }}
        onChange={(_, next: 'overview' | 'checks') => go({ path: next === 'checks' ? statsChecksPath() : statsPath() })}
      >
        <Tab value="overview" label={LABELS.overview} sx={TAB_SX} />
        <Tab value="checks" label={LABELS.checks} sx={TAB_SX} />
      </Tabs>
      <Box
        role="tabpanel"
        aria-label={LABELS[tab]}
        sx={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}
      >
        {children}
      </Box>
    </Box>
  );
}
