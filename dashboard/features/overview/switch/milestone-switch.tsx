import type { ReactElement } from 'react';
import type { OverviewMilestonePick, OverviewScope } from '@contract/api';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';

interface MilestoneSwitchProps {
  scope: OverviewScope;
  selected: OverviewMilestonePick | null;
  onSelect: (number: number | 'all') => void;
}

function pillWords(pick: OverviewMilestonePick): string {
  const { time, tasks } = pick.block;
  if (time.startedAt === null) return `M${pick.number} · not started`;
  return time.finished ? `M${pick.number} · done` : `M${pick.number} · ${tasks.percent}%`;
}

function Pill({ words, pressed, onClick }: { words: string; pressed: boolean; onClick: () => void }): ReactElement {
  return (
    <Button
      size="small"
      variant={pressed ? 'contained' : 'outlined'}
      aria-pressed={pressed}
      onClick={onClick}
      sx={{ borderRadius: 4, minHeight: { xs: 40, md: 'auto' }, overflowWrap: 'anywhere', textTransform: 'none' }}
    >
      {words}
    </Button>
  );
}

/** One pill per milestone with its percent, "not started" or done, then All milestones. */
export function MilestoneSwitch({ scope, selected, onSelect }: MilestoneSwitchProps): ReactElement | null {
  if (scope.milestones.length === 0) return null;
  return (
    <Box role="group" aria-label="Milestone" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
      {scope.milestones.map((pick) => (
        <Pill
          key={pick.number}
          words={pillWords(pick)}
          pressed={pick === selected}
          onClick={() => onSelect(pick.number)}
        />
      ))}
      <Pill words="All milestones" pressed={selected === null} onClick={() => onSelect('all')} />
    </Box>
  );
}
