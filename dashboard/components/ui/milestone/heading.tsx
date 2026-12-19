import type { ReactElement } from 'react';
import type { OverviewMilestonePick, OverviewScope } from '@contract/api';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { MilestoneSwitch } from '../progress/milestone-switch';
import { StateChips } from './state-chips';

interface MilestoneHeadingProps {
  scope: OverviewScope;
  /** The picked milestone; null is All milestones, which shows the backlog's name and no goal. */
  pick: OverviewMilestonePick | null;
  onSelect: (number: number | 'all') => void;
}

/** The milestone pills over the milestone's title and goal (the backlog's name for All milestones), then three state chips. */
export function MilestoneHeading({ scope, pick, onSelect }: MilestoneHeadingProps): ReactElement {
  return (
    <Box component="section" aria-label="Milestone heading" sx={{ display: 'grid', gap: 1.5, minWidth: 0 }}>
      <MilestoneSwitch scope={scope} selected={pick} onSelect={onSelect} />
      <Typography
        component="h1"
        sx={{
          fontSize: { xs: '2rem', md: '2.25rem' },
          fontWeight: 600,
          lineHeight: 1.1,
          letterSpacing: '-0.03em',
          overflowWrap: 'anywhere',
        }}
      >
        {pick?.title ?? scope.backlog}
      </Typography>
      {pick === null ? null : (
        <Typography
          color="text.secondary"
          sx={{
            maxWidth: '40rem',
            fontSize: '1rem',
            lineHeight: 1.6,
            overflowWrap: 'anywhere',
            display: '-webkit-box',
            WebkitLineClamp: 2,
            WebkitBoxOrient: 'vertical',
            overflow: 'hidden',
          }}
        >
          {pick.goal}
        </Typography>
      )}
      <StateChips scope={scope} />
    </Box>
  );
}
