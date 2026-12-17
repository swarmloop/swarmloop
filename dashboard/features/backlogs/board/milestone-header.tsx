import { useState, type MouseEvent, type ReactElement, type ReactNode } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import LinearProgress from '@mui/material/LinearProgress';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import type { BacklogView } from '@contract/backlog/backlog';
import { milestoneWork } from '@contract/steps/milestone-work';
import { acceptMilestone, runMilestone } from '../../../lib/endpoints/backlog-endpoints';
import { DisclosureIcon } from '../../../components/ui/disclosure-icon';
import { duration, wholeDollars } from '../../../lib/format/format';
import { ConfirmDialog } from '../../shell';
import { DragHandle } from '../drag/row-handle';
import type { DragTarget } from '../drag/use-row-drag';
import { MilestoneDetails } from '../panel/milestone-details';
import { requirementsMet, type Milestone } from '../drag/milestone-groups';
import { MILESTONE_ID_PREFIX } from '../drag/use-board-order';

const STATE_WORDS: Record<Milestone['status'], string> = {
  active: 'Active',
  queued: 'Queued',
  proposed: 'Proposed',
  accepted: 'Accepted',
};

/** The place of a queued or a proposed milestone among those of its status, where it can be dragged. */
export interface MilestonePlace {
  group: string;
  index: number;
  count: number;
}

interface MilestoneHeaderProps {
  view: BacklogView;
  milestone: Milestone;
  owner: boolean;
  folded: boolean;
  onToggle: () => void;
  onView: (view: BacklogView) => void;
  /** Set for a queued or a proposed milestone only. */
  place: MilestonePlace | null;
  onDrop: (id: string, target: DragTarget) => void;
}

function stopClick(event: MouseEvent): void {
  event.stopPropagation();
}

/** The cost of a milestone with its two parts in the tooltip, as the server counted them. */
function MilestoneCost({ cost }: { cost: Milestone['cost'] }): ReactElement {
  return (
    <Tooltip
      title={`${wholeDollars(cost.usd)}: tasks ${wholeDollars(cost.tasksUsd)}, planner ${wholeDollars(cost.plannerUsd)}`}
    >
      <Typography component="span" variant="body2" sx={{ fontVariantNumeric: 'tabular-nums' }}>
        {wholeDollars(cost.usd)}
      </Typography>
    </Tooltip>
  );
}

/** The one action of a milestone for the owner: Run on a proposed one, Accept on the active one once its work is done. */
function MilestoneAction({
  view,
  milestone,
  owner,
  onView,
}: Pick<MilestoneHeaderProps, 'view' | 'milestone' | 'owner' | 'onView'>): ReactElement | null {
  const [accepting, setAccepting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState('');
  const run = async (): Promise<void> => {
    setBusy(true);
    setRefusal('');
    try {
      onView(await runMilestone(view.name, milestone.number));
    } catch (error) {
      setRefusal(error instanceof Error ? error.message : 'The start was refused.');
    } finally {
      setBusy(false);
    }
  };
  if (!owner || (milestone.status !== 'proposed' && milestone.status !== 'active')) {
    return null;
  }
  return (
    <Box onClick={stopClick} sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
      {milestone.status === 'proposed' ? (
        <Button
          size="small"
          variant="outlined"
          aria-label={`Run M${milestone.number}`}
          disabled={busy}
          onClick={() => void run()}
        >
          Run
        </Button>
      ) : (
        <>
          <Button
            size="small"
            variant="outlined"
            aria-label={`Accept M${milestone.number}`}
            disabled={!milestoneWork(view, milestone.number).done}
            onClick={() => setAccepting(true)}
          >
            Accept
          </Button>
          <ConfirmDialog
            open={accepting}
            title={`Accept M${milestone.number}?`}
            body="The milestone closes and the next queued one starts. This cannot be undone."
            verb="Accept milestone"
            tone="primary"
            onConfirm={async () => onView(await acceptMilestone(view.name, milestone.number))}
            onClose={() => setAccepting(false)}
          />
        </>
      )}
      {refusal !== '' ? (
        <Typography role="alert" variant="caption" color="error">
          {refusal}
        </Typography>
      ) : null}
    </Box>
  );
}

/** A group's header row: a click folds the group; the handle, when it has one, drags it among its status. */
function HeaderRow({
  label,
  folded,
  onToggle,
  place,
  handle,
  children,
}: {
  label: string;
  folded: boolean;
  onToggle: () => void;
  place?: MilestonePlace | null;
  handle?: ReactNode;
  children: ReactNode;
}): ReactElement {
  return (
    <Box
      onClick={onToggle}
      data-drag-group={place?.group}
      data-drag-index={place?.index}
      sx={{
        display: 'grid',
        gap: 0.5,
        minWidth: 0,
        px: 1,
        py: 0.5,
        bgcolor: 'action.hover',
        borderTop: 1,
        borderColor: 'divider',
        cursor: 'pointer',
      }}
    >
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5, minWidth: 0 }}>
        {handle ? (
          <Box onClick={stopClick} sx={{ display: 'flex' }}>
            {handle}
          </Box>
        ) : null}
        <Button
          size="small"
          color="inherit"
          aria-expanded={!folded}
          startIcon={<DisclosureIcon open={!folded} />}
          onClick={(event) => {
            event.stopPropagation();
            onToggle();
          }}
          sx={{ textTransform: 'none', fontWeight: 600, minWidth: 0, textAlign: 'left', overflowWrap: 'anywhere' }}
        >
          {label}
        </Button>
        {children}
      </Box>
    </Box>
  );
}

/** The header of a milestone's group on the board: title, state, progress, requirements, ETA, cost, its action and its goal. */
export function MilestoneHeader({
  view,
  milestone,
  owner,
  folded,
  onToggle,
  onView,
  place,
  onDrop,
}: MilestoneHeaderProps): ReactElement {
  const work = milestoneWork(view, milestone.number);
  const met = requirementsMet(view, milestone.number);
  const title = `M${milestone.number} · ${milestone.title}`;
  return (
    <HeaderRow
      label={title}
      folded={folded}
      onToggle={onToggle}
      place={place}
      handle={
        place ? (
          <DragHandle label={title} id={`${MILESTONE_ID_PREFIX}${milestone.number}`} at={place} onDrop={onDrop} />
        ) : undefined
      }
    >
      <Typography variant="caption" color="text.secondary">
        {STATE_WORDS[milestone.status]}
      </Typography>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 120 }}>
        <LinearProgress
          aria-label={`${title} progress`}
          variant="determinate"
          value={work.total === 0 ? 0 : (work.settled / work.total) * 100}
          sx={{ width: 80, height: 4, borderRadius: 1 }}
        />
        <Typography variant="caption">{`${work.settled}/${work.total} tasks`}</Typography>
      </Box>
      <Typography variant="caption">{`${met.closed}/${met.total} requirements met`}</Typography>
      {milestone.etaMs === null ? null : (
        <Typography variant="caption" color="text.secondary">{`~${duration(milestone.etaMs)} left`}</Typography>
      )}
      <MilestoneCost cost={milestone.cost} />
      <MilestoneAction view={view} milestone={milestone} owner={owner} onView={onView} />
      <Box onClick={stopClick} sx={{ flexBasis: '100%', minWidth: 0, pl: 5 }}>
        <MilestoneDetails milestone={milestone} />
      </Box>
    </HeaderRow>
  );
}

/** The header of the backlog items, which have no milestone: its name and its count. */
export function ItemsHeader({
  count,
  folded,
  onToggle,
}: {
  count: number;
  folded: boolean;
  onToggle: () => void;
}): ReactElement {
  return (
    <HeaderRow label={`Backlog items (${count})`} folded={folded} onToggle={onToggle}>
      {null}
    </HeaderRow>
  );
}
