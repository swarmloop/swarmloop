import type { ReactElement, ReactNode } from 'react';
import type { OverviewTaskCounts } from '@contract/api';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { plural } from '../../../lib/format/format';

function Figure({ children }: { children: ReactNode }): ReactElement {
  return (
    <Box component="strong" sx={{ fontWeight: 500, color: 'text.primary' }}>
      {children}
    </Box>
  );
}

/** What the scope holds: its repositories, and its tasks with the epics and subtasks among them. */
export function ScopeCounts({ tasks }: { tasks: OverviewTaskCounts }): ReactElement {
  return (
    <Typography
      variant="body2"
      color="text.secondary"
      sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 3, fontSize: '0.8125rem' }}
    >
      <span>
        <Figure>{tasks.repositories}</Figure>
        {` ${plural(tasks.repositories, 'repository', 'repositories')}`}
      </span>
      <span>
        <Figure>{tasks.total}</Figure>
        {` ${plural(tasks.total, 'task', 'tasks')}, `}
        <Figure>{tasks.epics}</Figure>
        {` of them ${plural(tasks.epics, 'an epic', 'epics')} with `}
        <Figure>{tasks.subtasks}</Figure>
        {` ${plural(tasks.subtasks, 'subtask', 'subtasks')}`}
      </span>
    </Typography>
  );
}
