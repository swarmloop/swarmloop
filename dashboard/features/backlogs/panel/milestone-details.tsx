import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import type { BacklogView } from '@contract/backlog/backlog';
import { MarkdownBody } from '../../../components/ui/markdown-body';
import { isLong } from '../../run';

/** One milestone's goal, wrapped; a long one folds behind `Show the whole goal`. */
export function MilestoneDetails({ milestone }: { milestone: BacklogView['milestones'][number] }): ReactElement {
  const goal = <MarkdownBody text={milestone.goal} />;
  return (
    <Box sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
      {isLong(milestone.goal) ? (
        <Box component="details">
          <Box component="summary" sx={{ cursor: 'pointer', fontSize: 14 }}>
            Show the whole goal
          </Box>
          {goal}
        </Box>
      ) : (
        goal
      )}
    </Box>
  );
}
