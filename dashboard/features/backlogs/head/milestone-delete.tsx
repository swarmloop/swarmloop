'use client';

import { type ReactElement, useState } from 'react';
import Button from '@mui/material/Button';
import type { OverviewBlock, OverviewMilestonePick } from '@contract/api';
import type { BacklogView } from '@contract/backlog/backlog';
import type { BacklogItemsPart } from '@contract/backlog/chat';
import { deleteBacklogMilestone } from '../../../lib/endpoints/backlog-endpoints';
import { ConfirmDialog } from '../../shell';

interface MilestoneDeleteProps {
  view: BacklogView;
  /** The figures of the picked milestone: its own task total. */
  block: OverviewBlock;
  /** The picked milestone; Delete is offered for a queued or an active one. */
  pick: OverviewMilestonePick | null;
  owner: boolean;
  onItems: (items: BacklogItemsPart) => void;
  onSelect: (selection: number | 'all' | 'items') => void;
}

export function count(value: number, noun: string): string {
  if (value === 0) return `no ${noun}s`;
  return `${value} ${noun}${value === 1 ? '' : 's'}`;
}

/** Delete for the owner of a queued or an active milestone that has not started, through a confirm; the page then shows the active milestone, or All milestones. */
export function MilestoneDelete({
  view,
  block,
  pick,
  owner,
  onItems,
  onSelect,
}: MilestoneDeleteProps): ReactElement | null {
  const [asking, setAsking] = useState(false);
  if (!owner || (pick?.status !== 'queued' && pick?.status !== 'active') || block.time.startedAt !== null) return null;
  const label = `M${pick.number}`;
  return (
    <>
      <Button
        size="small"
        variant="outlined"
        color="inherit"
        sx={{ borderColor: 'divider' }}
        aria-label={`Delete ${label}`}
        onClick={() => setAsking(true)}
      >
        Delete
      </Button>
      <ConfirmDialog
        open={asking}
        title={`Delete ${label} · ${pick.title}?`}
        body={`Deleting ${label} also deletes its ${count(block.tasks.total, 'task')}. This cannot be undone.`}
        verb="Delete milestone"
        onConfirm={async () => {
          const part = await deleteBacklogMilestone(view.name, pick.number);
          onItems(part);
          const others = [...part.milestones.changed, ...view.milestones].filter(
            (milestone) => milestone.number !== pick.number,
          );
          // The returned milestones come first: the one the delete made active is still queued in the view held before it.
          onSelect(others.find((milestone) => milestone.status === 'active')?.number ?? 'all');
        }}
        onClose={() => setAsking(false)}
      />
    </>
  );
}
