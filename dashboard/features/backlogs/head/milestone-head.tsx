'use client';

import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import type { OverviewMilestonePick, OverviewScope } from '@contract/api';
import type { BacklogView } from '@contract/backlog/backlog';
import type { BacklogChatView, BacklogItemsPart } from '@contract/backlog/chat';
import type { StatusCounts } from '@contract/steps/status-counts';
import { MilestoneHeading } from '../../../components/ui/milestone/heading';
import { MilestoneProgress } from '../../../components/ui/milestone/progress';
import { lastPlaceOf } from '../drag/milestone-groups';
import { BacklogDelete } from './backlog-delete';
import { MilestoneActions } from './milestone-actions';
import { NewestReport } from './newest-report';

interface MilestoneHeadProps {
  view: BacklogView;
  scope: OverviewScope;
  /** The planner chat the page holds, which the backlog's delete counts. */
  chat: BacklogChatView;
  /** The picked milestone; null is All milestones, or Backlog items when `itemsPicked` is true. */
  pick: OverviewMilestonePick | null;
  owner: boolean;
  login: string | null;
  onItems: (items: BacklogItemsPart) => void;
  /** The tasks with no milestone, counted; they get the Backlog items pill. */
  items: StatusCounts;
  itemsPicked: boolean;
  onSelect: (selection: number | 'all' | 'items') => void;
}

/** The milestone's heading and progress card with its buttons and newest report link, or the Backlog items heading with no card while the items are picked. */
export function MilestoneHead({
  view,
  scope,
  chat,
  pick,
  owner,
  login,
  onItems,
  items,
  itemsPicked,
  onSelect,
}: MilestoneHeadProps): ReactElement {
  const block = pick?.block ?? scope.all;
  const itemsPill = {
    count: items.running + items.waiting,
    selected: itemsPicked,
    onSelect: () => onSelect('items'),
    drop: lastPlaceOf(null),
  };
  return (
    <Box className="backlog-heading">
      <MilestoneHeading scope={scope} pick={pick} onSelect={onSelect} items={itemsPill} />
      {itemsPicked ? null : (
        <MilestoneProgress
          block={block}
          mergeMode={view.mergeMode}
          status={pick?.status}
          paused={scope.paused}
          aside={<NewestReport view={view} selection={pick?.number ?? 'all'} />}
          actions={
            <MilestoneActions
              view={view}
              paused={scope.paused}
              block={block}
              pick={pick}
              owner={owner}
              login={login}
              onItems={onItems}
              onSelect={onSelect}
              trailing={owner ? <BacklogDelete view={view} chat={chat} scope={scope} /> : null}
            />
          }
        />
      )}
    </Box>
  );
}
