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
  /** The picked milestone; Delete is offered for a proposed or a queued one. */
  pick: OverviewMilestonePick | null;
  owner: boolean;
  onItems: (items: BacklogItemsPart) => void;
  onSelect: (selection: number | 'all' | 'items') => void;
}

export function count(value: number, noun: string): string {
  if (value === 0) return `no ${noun}s`;
  return `${value} ${noun}${value === 1 ? '' : 's'}`;
}

/** Delete for the owner of a proposed or a queued milestone, through a confirm; the page then shows the active milestone, or All milestones. */
export function MilestoneDelete({
  view,
  block,
  pick,
  owner,
  onItems,
  onSelect,
}: MilestoneDeleteProps): ReactElement | null {
  const [asking, setAsking] = useState(false);
  if (!owner || (pick?.status !== 'proposed' && pick?.status !== 'queued')) return null;
  const requirements = view.requirements.filter((requirement) => requirement.milestone === pick.number).length;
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
        body={`Deleting ${label} also deletes its ${count(block.tasks.total, 'task')} and ${count(requirements, 'requirement')}. This cannot be undone.`}
        verb="Delete milestone"
        tone="danger"
        onConfirm={async () => {
          onItems(await deleteBacklogMilestone(view.name, pick.number));
          onSelect(view.milestones.find((milestone) => milestone.status === 'active')?.number ?? 'all');
        }}
        onClose={() => setAsking(false)}
      />
    </>
  );
}
