'use client';

import { type ReactElement, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { BacklogSwitch } from '../../components/ui/progress/backlog-switch';
import { MilestoneSwitch } from '../../components/ui/progress/milestone-switch';
import { backlogPath } from '../../lib/endpoints/backlog-path';
import { BacklogTabs } from './backlog-tabs';
import { BoardPlaceholder } from './first-paint';
import { BacklogHeading } from './head/backlog-heading';
import { StateCard } from './head/state-card';
import { useMilestoneWord } from './head/use-milestone-word';
import { NewBacklogDialog } from './new-backlog-dialog';
import { useBacklog } from './data/use-backlog';
import { useBacklogFigures } from './use-backlog-figures';
import { usePanelPage, useSidePanel } from '../shell';

/** The page lays the heading and the card side by side by the width of its own area, so the side panel's narrowed area stacks like a phone. */
const PAGE_SX = {
  containerType: 'inline-size',
  display: 'flex',
  flexDirection: 'column',
  gap: 3,
  minWidth: 0,
  '& .backlog-heading': { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 2, alignItems: 'start' },
  '@container (min-width: 900px)': {
    '& .backlog-heading': { gridTemplateColumns: 'minmax(0, 1fr) 345px' },
  },
  '& *': { overflowWrap: 'anywhere' },
} as const;

export function BacklogScreen({ name }: { name: string }): ReactElement {
  const { view, chat, login, error, onView, onChat } = useBacklog(name);
  const { figures, error: figuresError } = useBacklogFigures();
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const { openPlanner } = useSidePanel();
  usePanelPage({ backlog: name, task: null });
  const entry = figures?.backlogs.find((item) => item.backlog === name) ?? null;
  const milestones = entry
    ? [...entry.scope.milestones, ...entry.proposed].sort((left, right) => left.number - right.number)
    : [];
  const { pick, setMilestone } = useMilestoneWord(milestones, entry?.scope.activeMilestone ?? null);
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
  const failure = error ?? figuresError;
  if (failure) {
    return <Alert severity="error">{failure}</Alert>;
  }
  if (!view || !chat || !figures) {
    return <BoardPlaceholder />;
  }
  if (!entry) {
    return <Alert severity="error">The figures of this backlog are not known yet.</Alert>;
  }
  const scope = { ...entry.scope, milestones };
  const owner = login !== null && login === view.owner;
  return (
    <Box sx={PAGE_SX}>
      <BacklogSwitch
        scopes={[...figures.backlogs.map((item) => item.scope), figures.all]}
        selected={entry.scope}
        onSelect={(next) => router.push(next === 'all' ? '/?backlog=all' : backlogPath(next))}
      >
        <Button
          size="small"
          variant="outlined"
          onClick={() => setCreating(true)}
          sx={{
            borderRadius: 4,
            borderStyle: 'dashed',
            minHeight: { xs: 40, md: 'auto' },
            overflowWrap: 'anywhere',
            textTransform: 'none',
          }}
        >
          + New backlog
        </Button>
      </BacklogSwitch>
      <NewBacklogDialog open={creating} onClose={() => setCreating(false)} />
      <MilestoneSwitch scope={scope} selected={pick} onSelect={setMilestone} />
      <Box className="backlog-heading">
        <BacklogHeading pick={pick} scope={scope} view={view} owner={owner} onView={onView} />
        <StateCard name={name} pick={pick} scope={scope} view={view} login={login} owner={owner} onView={onView} />
      </Box>
      <BacklogTabs
        view={view}
        chat={chat}
        login={login}
        owner={owner}
        milestone={pick?.number ?? 'all'}
        count={(pick?.block ?? scope.all).tasks.total}
        onView={onView}
        onChat={onChat}
      />
    </Box>
  );
}
