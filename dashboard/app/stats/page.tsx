'use client';

import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import { useSelectedBacklog } from '../../features/shell';
import { ReadinessLine } from '../../features/readiness';
import { ChecksAndCi, OverviewFooter, StatsFrame, StatsOverview } from '../../features/stats';
import { useViewUrl } from '../../lib/view-url';
import { statsTabOf } from '../../lib/view-paths';

function ChecksTab(): ReactElement {
  const { name } = useSelectedBacklog();
  return <ChecksAndCi backlog={name} />;
}

/** The Stats page of both tabs: `/stats/checks` serves this page too, so a tab change by the path swaps the tab and not the route. */
export default function StatsPage(): ReactElement {
  const { pathname } = useViewUrl();
  return (
    <StatsFrame>
      {statsTabOf(pathname) === 'checks' ? (
        <ChecksTab />
      ) : (
        <>
          <StatsOverview />
          <Box sx={{ mt: 'auto' }}>
            <OverviewFooter>
              <ReadinessLine />
            </OverviewFooter>
          </Box>
        </>
      )}
    </StatsFrame>
  );
}
