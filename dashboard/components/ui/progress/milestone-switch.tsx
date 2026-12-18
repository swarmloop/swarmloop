import type { ReactElement } from 'react';
import type { OverviewMilestonePick, OverviewScope } from '@contract/api';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { alpha } from '@mui/material/styles';

interface MilestoneSwitchProps {
  scope: OverviewScope;
  selected: OverviewMilestonePick | null;
  onSelect: (number: number | 'all') => void;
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
}: {
  words: string;
  percent?: string;
  pressed: boolean;
  onClick: () => void;
}): ReactElement {
  return (
    <Button
      size="small"
      variant="text"
      color="inherit"
      aria-pressed={pressed}
      onClick={onClick}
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

/** One pill per milestone with its percent, "not started" or done, then All milestones after a separator. */
export function MilestoneSwitch({ scope, selected, onSelect }: MilestoneSwitchProps): ReactElement | null {
  if (scope.milestones.length === 0) return null;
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
      <Box
        aria-hidden
        data-testid="milestone-separator"
        sx={{ width: '1px', height: 16, bgcolor: 'divider', mx: 0.5 }}
      />
      <Pill words="All milestones" pressed={selected === null} onClick={() => onSelect('all')} />
    </Box>
  );
}
