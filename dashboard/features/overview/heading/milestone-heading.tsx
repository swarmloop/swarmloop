import type { ReactElement } from 'react';
import type { OverviewMilestonePick, OverviewScope } from '@contract/api';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';

interface MilestoneHeadingProps {
  scope: OverviewScope;
  milestone: OverviewMilestonePick | null;
}

/** The title of the selected milestone, or the backlog's name, or All backlogs. */
function titleOf({ scope, milestone }: MilestoneHeadingProps): string {
  return milestone?.title ?? scope.backlog ?? 'All backlogs';
}

/** The milestone's title large, and its goal word for word. */
export function MilestoneHeading({ scope, milestone }: MilestoneHeadingProps): ReactElement {
  return (
    <Box component="header" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }}>
      <Typography
        component="h1"
        sx={{
          fontSize: { xs: '2rem', md: '2.75rem' },
          fontWeight: 600,
          lineHeight: 1.1,
          letterSpacing: '-0.03em',
          overflowWrap: 'anywhere',
        }}
      >
        {titleOf({ scope, milestone })}
      </Typography>
      {milestone ? (
        <Typography
          color="text.secondary"
          sx={{ maxWidth: '40rem', fontSize: '1.0625rem', lineHeight: 1.6, overflowWrap: 'anywhere' }}
        >
          {milestone.goal}
        </Typography>
      ) : null}
    </Box>
  );
}
