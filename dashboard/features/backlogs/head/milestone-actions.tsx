'use client';

import { type ReactElement, type ReactNode, useState } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import PauseIcon from '@mui/icons-material/Pause';
import type { OverviewBlock, OverviewMilestonePick } from '@contract/api';
import type { BacklogView } from '@contract/backlog/backlog';
import type { BacklogItemsPart } from '@contract/backlog/chat';
import { milestoneWork } from '@contract/steps/milestone-work';
import { milestoneStatus } from '../../../components/ui/milestone/status';
import { acceptMilestone, pauseBacklog, runMilestone, unpauseBacklog } from '../../../lib/endpoints/backlog-endpoints';
import { ConfirmDialog } from '../../shell';
import { MilestoneDelete } from './milestone-delete';

interface MilestoneActionsProps {
  view: BacklogView;
  /** Whether the backlog is paused, as its scope says. */
  paused: boolean;
  /** The figures the progress card shows: Pause is offered only while its status line says In progress. */
  block: OverviewBlock;
  /** The picked milestone; null is All milestones, which has no Start and no Accept. */
  pick: OverviewMilestonePick | null;
  owner: boolean;
  login: string | null;
  onItems: (items: BacklogItemsPart) => void;
  /** Picks a milestone on the page; only the backlog page gives it, and only there is Delete offered. */
  onSelect?: (selection: number | 'all' | 'items') => void;
  /** Ends the row of buttons, after Accept; the backlog page gives the delete of the backlog. */
  trailing?: ReactNode;
}

/** Pause or Resume for a signed-in person, Start for the owner of a proposed milestone, Delete for a proposed or a queued one, Accept for an active one. */
export function MilestoneActions({
  view,
  paused,
  block,
  pick,
  owner,
  login,
  onItems,
  onSelect,
  trailing,
}: MilestoneActionsProps): ReactElement {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [accepting, setAccepting] = useState(false);

  const send = (call: () => Promise<BacklogItemsPart>, failure: string): void => {
    setBusy(true);
    setError(null);
    call()
      .then(onItems)
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : failure))
      .finally(() => setBusy(false));
  };

  const toggle = (): ReactElement | null => {
    if (login === null) return null;
    if (paused) {
      return (
        <Button
          size="small"
          variant="outlined"
          color="inherit"
          sx={{ borderColor: 'divider' }}
          disabled={busy}
          onClick={() => send(() => unpauseBacklog(view.name), 'resume failed')}
        >
          Resume
        </Button>
      );
    }
    if (milestoneStatus(paused, block, pick?.status).word !== 'In progress') return null;
    return (
      <Button
        size="small"
        variant="outlined"
        color="inherit"
        sx={{ borderColor: 'divider' }}
        startIcon={<PauseIcon />}
        disabled={busy}
        onClick={() => send(() => pauseBacklog(view.name), 'pause failed')}
      >
        Pause
      </Button>
    );
  };

  return (
    <>
      {toggle()}
      {owner && !paused && pick?.status === 'proposed' ? (
        <Button
          size="small"
          variant="contained"
          disabled={busy}
          onClick={() => send(() => runMilestone(view.name, pick.number), 'The start was refused.')}
        >
          Start
        </Button>
      ) : null}
      {onSelect ? (
        <MilestoneDelete view={view} block={block} pick={pick} owner={owner} onItems={onItems} onSelect={onSelect} />
      ) : null}
      {owner && pick?.status === 'active' ? (
        <Button
          size="small"
          variant="outlined"
          color="inherit"
          sx={{ borderColor: 'divider' }}
          aria-label={`Accept M${pick.number}`}
          disabled={!milestoneWork(view, pick.number).done}
          onClick={() => setAccepting(true)}
        >
          Accept
        </Button>
      ) : null}
      {trailing}
      {error ? (
        <Alert severity="error" role="alert" sx={{ flexBasis: '100%' }}>
          {error}
        </Alert>
      ) : null}
      {owner && pick?.status === 'active' ? (
        <ConfirmDialog
          open={accepting}
          title={`Accept M${pick.number}?`}
          body="The milestone closes and the next queued one starts. This cannot be undone."
          verb="Accept milestone"
          tone="primary"
          onConfirm={async () => onItems(await acceptMilestone(view.name, pick.number))}
          onClose={() => setAccepting(false)}
        />
      ) : null}
    </>
  );
}
