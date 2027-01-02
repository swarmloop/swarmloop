import type { ReactElement } from 'react';
import type { OverviewMilestonePick, OverviewScope } from '@contract/api';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { alpha } from '@mui/material/styles';

/** The Backlog items pill: the count of its tasks not merged or skipped, and whether it is picked. Only the Backlog page has it. */
export interface ItemsPill {
  count: number;
  selected: boolean;
  onSelect: () => void;
  /** The attributes that make the pill a place a dragged task drops on. */
  drop?: Record<`data-${string}`, string | number>;
}

interface MilestoneSwitchProps {
  scope: OverviewScope;
  /** The picked milestone; null is All milestones, or Backlog items when `items` is selected. */
  selected: OverviewMilestonePick | null;
  onSelect: (number: number | 'all') => void;
  items?: ItemsPill;
}

/** The words of a pill and its percent, which is drawn in its own colour. */
function pillWords(pick: OverviewMilestonePick): { words: string; percent?: string } {
  const { time, tasks } = pick.block;
  if (time.startedAt === null) return { words: `M${pick.number} · not started` };
  if (time.finished) return { words: `M${pick.number} · done` };
  return { words: `M${pick.number} ·`, percent: `${tasks.percent}%` };
}

function Pill({
  words,
  percent,
  pressed,
  onClick,
  drop,
}: {
  words: string;
  percent?: string;
  pressed: boolean;
  onClick: () => void;
  drop?: Record<`data-${string}`, string | number>;
}): ReactElement {
  return (
    <Button
      size="small"
      variant="text"
      color="inherit"
      aria-pressed={pressed}
      onClick={onClick}
      {...drop}
      sx={{
        borderRadius: 0.6,
        px: 1.5,
        minHeight: { xs: 40, md: 'auto' },
        overflowWrap: 'anywhere',
        textTransform: 'none',
        fontSize: '0.75rem',
        fontWeight: 400,
        color: pressed ? 'text.primary' : 'text.secondary',
        bgcolor: pressed ? (theme) => alpha(theme.palette.success.main, 0.16) : 'transparent',
      }}
    >
      {words}
      {percent === undefined ? null : (
        <>
          {' '}
          <Box component="span" sx={{ color: 'primary.main', ml: 0.5 }}>
            {percent}
          </Box>
        </>
      )}
    </Button>
  );
}

/** One pill per milestone with its percent, "not started" or done, then the Backlog items pill when given, then All milestones after a separator. */
export function MilestoneSwitch({ scope, selected, onSelect, items }: MilestoneSwitchProps): ReactElement | null {
  if (scope.milestones.length === 0 && items === undefined) return null;
  return (
    <Box role="group" aria-label="Milestone" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
      {scope.milestones.map((pick) => (
        <Pill
          key={pick.number}
          {...pillWords(pick)}
          pressed={pick === selected}
          onClick={() => onSelect(pick.number)}
        />
      ))}
      {items === undefined ? null : (
        <Pill
          words={`Backlog items ${items.count}`}
          pressed={items.selected}
          onClick={items.onSelect}
          drop={items.drop}
        />
      )}
      <Box
        aria-hidden
        data-testid="milestone-separator"
        sx={{ width: '1px', height: 16, bgcolor: 'divider', mx: 0.5 }}
      />
      <Pill words="All milestones" pressed={selected === null && !items?.selected} onClick={() => onSelect('all')} />
    </Box>
  );
}
