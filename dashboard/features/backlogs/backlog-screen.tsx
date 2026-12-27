'use client';

import { type ReactElement, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import type { OverviewMilestonePick, OverviewScope } from '@contract/api';
import type { StatusCounts } from '@contract/steps/status-counts';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import { backlogPath } from '../../lib/endpoints/backlog-path';
import { BacklogTabs } from './backlog-tabs';
import { BoardPlaceholder } from './first-paint';
import { BacklogHeading } from './head/backlog-heading';
import { MilestoneHead } from './head/milestone-head';
import { useMilestoneWord } from './head/use-milestone-word';
import { milestonesByNumber, shownTaskCount } from './milestones/milestone-words';
import { useBacklog } from './data/use-backlog';
import { useBacklogChat } from './data/use-backlog-chat';
import type { TaskSelection } from './tasks/section-tasks';
import { defaultBacklog, useBacklogFigures, usePanelPage, useSidePanel } from '../shell';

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

interface BacklogBoardProps {
  name: string;
  scope: OverviewScope;
  pick: OverviewMilestonePick | null;
  /** The tasks with no milestone, or null when there are none. */
  items: StatusCounts | null;
  selectedItems: boolean;
  onSelect: (selection: TaskSelection) => void;
}

/** The page of a backlog whose figures are known: it reads the tasks of the milestone the page shows, and the planner chat. */
function BacklogBoard({ name, scope, pick, items, selectedItems, onSelect }: BacklogBoardProps): ReactElement {
  const shown: TaskSelection = selectedItems ? 'items' : (pick?.number ?? 'all');
  const { view, login, error, onItems } = useBacklog(name, shown);
  const { chat, onChat } = useBacklogChat(name);
  const { openPlanner } = useSidePanel();
  // The Planner panel opens by itself only on the first visit, when the backlog has no tasks at all.
  const decided = useRef<string | null>(null);
  const empty = view !== null && view.taskCount === 0;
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
  if (!view || !chat) {
    return <BoardPlaceholder />;
  }
  const owner = login !== null && login === view.owner;
  return (
    <Box sx={PAGE_SX}>
      <MilestoneHead
        view={view}
        scope={scope}
        pick={pick}
        owner={owner}
        login={login}
        onItems={onItems}
        items={items}
        itemsPicked={selectedItems}
        onSelect={onSelect}
      />
      <BacklogHeading view={view} owner={owner} onItems={onItems} chat={chat} scope={scope} />
      <BacklogTabs
        view={view}
        chat={chat}
        login={login}
        owner={owner}
        milestone={shown}
        count={shownTaskCount(scope, pick, selectedItems)}
        onItems={onItems}
        onChat={onChat}
      />
    </Box>
  );
}

export function BacklogScreen({ name }: { name: string }): ReactElement {
  const router = useRouter();
  const { figures, error } = useBacklogFigures();
  usePanelPage({ backlog: name, task: null });
  const entry = figures?.backlogs.find((item) => item.backlog === name) ?? null;
  const milestones = milestonesByNumber(entry);
  const items = entry?.scope.items ?? null;
  const {
    pick,
    items: selectedItems,
    setMilestone,
  } = useMilestoneWord(milestones, entry?.scope.activeMilestone ?? null, items !== null);
  // A name the list does not hold goes to the default backlog, or to the list when there is none.
  const missing = figures !== null && entry === null;
  const fallback = figures === null ? null : defaultBacklog(figures.backlogs);
  useEffect(() => {
    if (missing) {
      router.replace(fallback === null ? '/backlogs' : backlogPath(fallback));
    }
  }, [missing, fallback, router]);
  if (error) {
    return <Alert severity="error">{error}</Alert>;
  }
  if (!figures || !entry) {
    return <BoardPlaceholder />;
  }
  return (
    <BacklogBoard
      name={name}
      scope={{ ...entry.scope, milestones }}
      pick={pick}
      items={items}
      selectedItems={selectedItems}
      onSelect={setMilestone}
    />
  );
}
