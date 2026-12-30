'use client';

import { type ReactElement, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { backlogPath } from '../../lib/endpoints/backlog-path';
import { useBacklogFigures, useSelectedBacklog } from '../shell';
import { NewBacklogDialog } from './new-backlog-dialog';
import { useBacklogs } from './data/use-backlogs';

/**
 * Opens the selected backlog, the one the header shows, or offers to make one when there is none. The page waits for the
 * figures, and shows their error when they cannot be read.
 */
export function BacklogsHome(): ReactElement | null {
  const router = useRouter();
  const { backlogs, loaded } = useBacklogs();
  const { error } = useBacklogFigures();
  const { name } = useSelectedBacklog();
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    if (name !== null) {
      router.replace(backlogPath(name));
    }
  }, [name, router]);
  if (error) {
    return <Alert severity="error">{error}</Alert>;
  }
  if (!loaded || backlogs.length > 0 || name !== null) {
    return null;
  }
  return (
    <Box sx={{ display: 'grid', gap: 2, justifyItems: 'start' }}>
      <Typography variant="h5" component="h1">
        No backlogs yet
      </Typography>
      <Typography color="text.secondary">A backlog plans the work of your repositories with you.</Typography>
      <Button variant="contained" onClick={() => setCreating(true)}>
        + New backlog
      </Button>
      <NewBacklogDialog open={creating} onClose={() => setCreating(false)} />
    </Box>
  );
}
