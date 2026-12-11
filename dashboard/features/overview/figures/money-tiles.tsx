import type { ReactElement } from 'react';
import type { OverviewMoneyTiles } from '@contract/api';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { duration, money } from '../../../lib/format/format';
import { figureSx } from '../figure-style';

interface TileProps {
  name: string;
  usd: number | null;
  ms: number | null;
  sentence: string;
}

function Tile({ name, usd, ms, sentence }: TileProps): ReactElement {
  return (
    <Box
      component="li"
      sx={{
        flex: '1 1 160px',
        minWidth: 0,
        p: 1.5,
        border: 1,
        borderColor: 'divider',
        borderRadius: 1,
        overflowWrap: 'anywhere',
      }}
    >
      <Typography variant="caption" color="text.secondary">
        {name}
      </Typography>
      {usd === null ? null : (
        <Typography variant="h5" component="p" sx={{ ...figureSx, color: 'var(--chart-money)' }}>
          {money(usd)}
        </Typography>
      )}
      {usd === null ? null : <Typography variant="body2">{ms === null ? 'no time yet' : duration(ms)}</Typography>}
      <Typography variant="body2" color="text.secondary">
        {sentence}
      </Typography>
    </Box>
  );
}

/** Three tiles: the milestone's total, an epic with its subtasks and a subtask, each with its average time. */
export function MoneyTiles({ money: tiles }: { money: OverviewMoneyTiles }): ReactElement {
  const { total, epic, subtask } = tiles;
  return (
    <Box component="section" aria-label="Money" sx={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
      <Typography variant="subtitle2" component="h2">
        Money
      </Typography>
      <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexWrap: 'wrap', gap: 1 }}>
        <Tile
          name="Milestone total"
          usd={total.usd}
          ms={total.ms}
          sentence={`${money(total.tasksUsd)} for tasks and ${money(total.plannerUsd)} for planners`}
        />
        <Tile
          name="An epic with its subtasks"
          usd={epic?.usd ?? null}
          ms={epic?.ms ?? null}
          sentence={
            epic
              ? `Average of ${epic.finished} finished epics, about ${epic.subtasks} subtasks each, their own steps included`
              : 'No finished epics yet'
          }
        />
        <Tile
          name="A subtask"
          usd={subtask?.usd ?? null}
          ms={subtask?.ms ?? null}
          sentence={subtask ? `Average of ${subtask.finished} finished subtasks` : 'No finished subtasks yet'}
        />
      </Box>
    </Box>
  );
}
