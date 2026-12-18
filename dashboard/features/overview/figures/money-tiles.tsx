import type { ReactElement, ReactNode } from 'react';
import type { OverviewMoneyTiles } from '@contract/api';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { money, plural, spanWords } from '../../../lib/format/format';
import { cardSx, overlineSx } from '../card-style';
import { figureSx } from '../figure-style';

interface TileProps {
  name: string;
  usd: number | null;
  /** The bold line under the dollars; null says there is no time yet. */
  time: string | null;
  sentence: ReactNode;
}

function Tile({ name, usd, time, sentence }: TileProps): ReactElement {
  return (
    <Box component="li" sx={{ ...cardSx, overflowWrap: 'anywhere' }}>
      <Typography component="p" sx={overlineSx}>
        {name}
      </Typography>
      {usd === null ? null : (
        <Typography
          component="p"
          sx={{ ...figureSx, color: 'secondary.main', fontSize: '2.5rem', fontWeight: 500, lineHeight: 1.3, mt: 1 }}
        >
          {money(usd)}
        </Typography>
      )}
      {usd === null ? null : (
        <Typography variant="body2" sx={{ fontWeight: 500, mt: 0.5 }}>
          {time ?? 'no time yet'}
        </Typography>
      )}
      <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
        {sentence}
      </Typography>
    </Box>
  );
}

function Dollars({ usd }: { usd: number }): ReactElement {
  return (
    <Box component="span" sx={figureSx}>
      {money(usd)}
    </Box>
  );
}

function epicSentence({ finished, subtasks }: { finished: number; subtasks: number }): string {
  const epics = `${finished} finished ${plural(finished, 'epic', 'epics')}`;
  const subtaskWord = plural(subtasks, 'subtask', 'subtasks');
  return finished === 1
    ? `${epics} of ${subtasks} ${subtaskWord}, its own planning and review included`
    : `${epics} of about ${subtasks} ${subtaskWord} each, their own planning and review included`;
}

function subtaskSentence(finished: number): string {
  const subtasks = `${finished} finished ${plural(finished, 'subtask', 'subtasks')}`;
  return finished === 1 ? `${subtasks}, from plan to merge` : `${subtasks}, each from plan to merge`;
}

/** Three tiles: the milestone's total, an epic with its subtasks and a subtask, each with its time. */
export function MoneyTiles({ money: tiles }: { money: OverviewMoneyTiles }): ReactElement {
  const { total, epic, subtask } = tiles;
  const epicMs = epic?.ms ?? null;
  const subtaskMs = subtask?.ms ?? null;
  return (
    <Box component="section" aria-label="Money" sx={{ minWidth: 0 }}>
      <Box
        component="ul"
        sx={{
          listStyle: 'none',
          m: 0,
          p: 0,
          display: 'grid',
          gridTemplateColumns: 'minmax(0, 1fr)',
          gap: 2.5,
          '@container (min-width: 900px)': { gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' },
        }}
      >
        <Tile
          name="Total"
          usd={total.usd}
          time={total.ms === null ? null : `in ${spanWords(total.ms)}`}
          sentence={
            <>
              {'tasks '}
              <Dollars usd={total.tasksUsd} />
              {' · planners '}
              <Dollars usd={total.plannerUsd} />
            </>
          }
        />
        <Tile
          name="An epic, with its subtasks"
          usd={epic?.usd ?? null}
          time={epicMs === null ? null : spanWords(epicMs)}
          sentence={epic ? epicSentence(epic) : 'No finished epics yet'}
        />
        <Tile
          name="A subtask"
          usd={subtask?.usd ?? null}
          time={subtaskMs === null ? null : `${spanWords(subtaskMs)} on average`}
          sentence={subtask ? subtaskSentence(subtask.finished) : 'No finished subtasks yet'}
        />
      </Box>
    </Box>
  );
}
