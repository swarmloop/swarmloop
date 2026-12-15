'use client';

import { type ReactElement, useEffect, useRef } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import { BacklogHeader } from './backlog-header';
import { BoardPlaceholder } from './board/first-paint';
import { BoardTable } from './board/table';
import { BacklogSections } from './panel/backlog-sections';
import { useBacklog } from './data/use-backlog';
import { usePanelPage, useSidePanel } from '../shell';

export function BacklogScreen({ name }: { name: string }): ReactElement {
  const { view, login, error, onView } = useBacklog(name);
  const { openPlanner } = useSidePanel();
  usePanelPage({ backlog: name, task: null });
  // The Planner panel opens by itself only on the first visit, when the backlog has no tasks to show.
  const decided = useRef<string | null>(null);
  const empty = view !== null && view.tasks.length === 0;
  const loaded = view !== null;
  useEffect(() => {
    if (loaded && decided.current !== name) {
      decided.current = name;
      if (empty) {
        openPlanner({ backlog: name }, { replace: true });
      }
    }
  }, [loaded, empty, name, openPlanner]);
  if (error) {
    return <Alert severity="error">{error}</Alert>;
  }
  if (!view) {
    return <BoardPlaceholder />;
  }
  const owner = login !== null && login === view.owner;
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
      <BacklogHeader view={view} login={login} onView={onView} />
      <BoardTable view={view} owner={owner} onView={onView} />
      <BacklogSections view={view} />
    </Box>
  );
}
