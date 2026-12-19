import type { ReactElement, ReactNode } from 'react';
import Box from '@mui/material/Box';
import type { FlowView } from '@contract/api';
import { TaskDecisions } from '../task/decisions';
import { noRetry, TabBody, TabSkeleton } from './tab-body';

/** The run's brief, drawn by the page that mounts the run (the brief feature imports the backlogs, which import the run), and for an epic the planner's decisions under it. */
export function BriefTab({ flow, brief }: { flow: FlowView; brief: ReactNode }): ReactElement {
  return (
    <TabBody loading={false} error={null} retry={noRetry} skeleton={<TabSkeleton label="Loading the brief" />}>
      <Box sx={{ minWidth: 0 }}>
        {brief}
        {flow.decisions ? (
          <Box sx={{ px: 2, pb: 2 }}>
            <TaskDecisions decisions={flow.decisions} />
          </Box>
        ) : null}
      </Box>
    </TabBody>
  );
}
