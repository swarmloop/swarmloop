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

/** The milestone's title and goal word for word, and what it holds. */
export function MilestoneHeading({ scope, milestone }: MilestoneHeadingProps): ReactElement {
  const { tasks } = milestone?.block ?? scope.all;
  return (
    <Box component="header" sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, minWidth: 0 }}>
      <Typography variant="h4" component="h1" sx={{ overflowWrap: 'anywhere' }}>
        {titleOf({ scope, milestone })}
      </Typography>
      {milestone ? <Typography sx={{ overflowWrap: 'anywhere' }}>{milestone.goal}</Typography> : null}
      <Typography variant="body2" color="text.secondary">
        {`${tasks.repositories} repositories · ${tasks.total} tasks, ${tasks.epics} of them epics with ${tasks.subtasks} subtasks`}
      </Typography>
    </Box>
  );
}
