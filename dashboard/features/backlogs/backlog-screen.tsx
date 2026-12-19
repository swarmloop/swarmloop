'use client';

import { type ReactElement, useEffect, useRef } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import { MilestoneHeading } from '../../components/ui/milestone/heading';
import { MilestoneProgress } from '../../components/ui/milestone/progress';
import { BacklogTabs } from './backlog-tabs';
import { BoardPlaceholder } from './first-paint';
import { BacklogHeading } from './head/backlog-heading';
import { MilestoneActions } from './head/milestone-actions';
import { useMilestoneWord } from './head/use-milestone-word';
import { milestonesByNumber } from './milestones/milestone-words';
import { useBacklog } from './data/use-backlog';
import { useBacklogFigures, usePanelPage, useSidePanel } from '../shell';

/** The page lays the heading and the card side by side by the width of its own area, so the side panel's narrowed area stacks like a phone. */
const PAGE_SX = {
  containerType: 'inline-size',
  display: 'flex',
  flexDirection: 'column',
  gap: 3,
  minWidth: 0,
  '& .backlog-heading': { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 2, alignItems: 'start' },
  '@container (min-width: 900px)': {
    '& .backlog-heading': { gridTemplateColumns: 'minmax(0, 1fr) 360px' },
  },
  '& *': { overflowWrap: 'anywhere' },
} as const;

export function BacklogScreen({ name }: { name: string }): ReactElement {
  const { view, chat, login, error, onView, onChat } = useBacklog(name);
  const { figures, error: figuresError } = useBacklogFigures();
  const { openPlanner } = useSidePanel();
  usePanelPage({ backlog: name, task: null });
  const entry = figures?.backlogs.find((item) => item.backlog === name) ?? null;
  const milestones = milestonesByNumber(entry);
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
  const block = pick?.block ?? scope.all;
  return (
    <Box sx={PAGE_SX}>
      <Box className="backlog-heading">
        <MilestoneHeading scope={scope} pick={pick} onSelect={setMilestone} />
        <MilestoneProgress
          block={block}
          mergeMode={view.mergeMode}
          paused={view.paused}
          actions={
            <MilestoneActions view={view} block={block} pick={pick} owner={owner} login={login} onView={onView} />
          }
        />
      </Box>
      <BacklogHeading view={view} owner={owner} onView={onView} />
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
