import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import type { BacklogView } from '@contract/backlog/backlog';
import type { BacklogItemsPart } from '@contract/backlog/chat';
import { DragHandle } from '../drag/row-handle';
import { boardGroups, type Milestone } from '../drag/milestone-groups';
import { MILESTONE_ID_PREFIX, useBoardOrder } from '../drag/use-board-order';
import { FoldedSection } from './folded-section';

const STATES = [
  { status: 'queued', word: 'Queued' },
  { status: 'proposed', word: 'Proposed' },
] as const;

/** The queued and the proposed milestones in their order, each movable by its handle among those of its status. */
export function MilestoneOrder({
  view,
  onItems,
}: {
  view: BacklogView;
  onItems: (items: BacklogItemsPart) => void;
}): ReactElement | null {
  const { drop, refusal } = useBoardOrder(view, onItems);
  const groups = boardGroups(view).flatMap((group) => (group.milestone ? [group.milestone] : []));
  const movable = groups.filter((item) => item.status === 'queued' || item.status === 'proposed');
  if (movable.length === 0) return null;
  const row = (item: Milestone, index: number, count: number, word: string): ReactElement => {
    const title = `M${item.number} · ${item.title}`;
    return (
      <Box
        key={item.number}
        component="li"
        data-drag-group={`milestones:${item.status}`}
        data-drag-index={index}
        sx={{ display: 'flex', alignItems: 'center', gap: 1, listStyle: 'none', minWidth: 0 }}
      >
        <DragHandle
          label={title}
          id={`${MILESTONE_ID_PREFIX}${item.number}`}
          at={{ group: `milestones:${item.status}`, index, count }}
          onDrop={drop}
        />
        <Typography sx={{ overflowWrap: 'anywhere' }}>{title}</Typography>
        <Typography variant="caption" color="text.secondary">
          {word}
        </Typography>
      </Box>
    );
  };
  return (
    <FoldedSection title="Milestones' order" count={movable.length}>
      {STATES.map(({ status, word }) => {
        const own = movable.filter((item) => item.status === status);
        return own.length === 0 ? null : (
          <Box key={status} component="ul" aria-label={word} sx={{ m: 0, p: 0 }}>
            {own.map((item, index) => row(item, index, own.length, word))}
          </Box>
        );
      })}
      {refusal !== '' ? (
        <Typography role="alert" variant="body2" color="error">
          {refusal}
        </Typography>
      ) : null}
    </FoldedSection>
  );
}
