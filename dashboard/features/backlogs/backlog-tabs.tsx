'use client';

import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import type { BacklogView } from '@contract/backlog/backlog';
import type { BacklogChatView, BacklogItemsPart } from '@contract/backlog/chat';
import { backlogPath } from '../../lib/endpoints/backlog-path';
import { useViewUrl } from '../../lib/view-url';
import { backlogChatPath, backlogTabOf } from '../../lib/view-paths';
import { BacklogChat } from './chat/backlog-chat';
import { useDecisions } from './data/use-decisions';
import { BacklogSections } from './panel/backlog-sections';
import { MilestoneOrder } from './panel/milestone-order';
import type { TaskSelection } from './tasks/section-tasks';
import { TaskSections } from './tasks/task-sections';

interface BacklogTabsProps {
  view: BacklogView;
  chat: BacklogChatView;
  login: string | null;
  owner: boolean;
  /** The picked milestone's number, 'items' for the tasks with no milestone, or 'all'. */
  milestone: TaskSelection;
  /** The count of the tasks the selection lists, merged ones included. */
  count: number;
  onItems: (items: BacklogItemsPart) => void;
  onChat: (chat: BacklogChatView) => void;
}

/** A tab reads quiet and regular; the open one reads in the text colour at a medium weight. */
const TAB_SX = {
  color: 'text.secondary',
  fontWeight: 400,
  '&.Mui-selected': { color: 'text.primary', fontWeight: 500 },
};

type PlannerChatTabProps = Pick<BacklogTabsProps, 'view' | 'chat' | 'login' | 'onItems' | 'onChat'>;

/** The Planner chat tab: the chat with the decisions of its backlog, which are read only once this tab is open. */
function PlannerChatTab({ view, chat, login, onItems, onChat }: PlannerChatTabProps): ReactElement {
  const decisions = useDecisions(view.name);
  return (
    <BacklogChat view={view} chat={chat} decisions={decisions ?? []} login={login} onItems={onItems} onChat={onChat} />
  );
}

/** The Tasks tab (the three sections, then the folded Requirements and milestones' order) and the Planner chat tab, the tab a path segment. */
export function BacklogTabs({
  view,
  chat,
  login,
  owner,
  milestone,
  count,
  onItems,
  onChat,
}: BacklogTabsProps): ReactElement {
  const { pathname, go } = useViewUrl();
  const tab = backlogTabOf(pathname);
  return (
    <Box sx={{ display: 'grid', gap: 2, minWidth: 0 }}>
      <Tabs
        value={tab}
        aria-label="Backlog tabs"
        sx={{ borderBottom: 1, borderColor: 'divider' }}
        onChange={(_, next: 'tasks' | 'chat') =>
          go({ path: next === 'chat' ? backlogChatPath(view.name) : backlogPath(view.name) })
        }
      >
        <Tab
          value="tasks"
          sx={TAB_SX}
          label={
            <span>
              Tasks <span style={{ fontFamily: 'var(--font-mono)' }}>{count}</span>
            </span>
          }
        />
        <Tab value="chat" label="Planner chat" sx={TAB_SX} />
      </Tabs>
      {tab === 'chat' ? (
        <Box role="tabpanel" aria-label="Planner chat" sx={{ minWidth: 0 }}>
          <PlannerChatTab view={view} chat={chat} login={login} onItems={onItems} onChat={onChat} />
        </Box>
      ) : (
        <Box role="tabpanel" aria-label="Tasks" sx={{ display: 'grid', gap: 2, minWidth: 0 }}>
          <TaskSections view={view} owner={owner} milestone={milestone} onItems={onItems} />
          <BacklogSections view={view} />
          <MilestoneOrder view={view} onItems={onItems} />
        </Box>
      )}
    </Box>
  );
}
