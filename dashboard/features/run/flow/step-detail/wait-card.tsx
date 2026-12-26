import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Typography from '@mui/material/Typography';
import { REASON } from '@contract/states/run-state';
import { movesOnlyByPerson } from '@contract/states/waits';
import type { FlowView } from '@contract/api';
import { localTime } from '../../../../lib/format/format';

/** What a waiting run waits for, by the thing its reason is on. */
const TITLES: Record<string, string> = {
  person: 'Waits for you',
  planner: 'Waits for its planner',
  outside: 'Waits for the host',
  run: 'Waits for another task',
  place: 'Waits for a free place',
  merge: 'Waits to merge',
  backlog: 'Waits to start',
};

/** The card of what holds the run now: what it waits for, since when, in the words of the run, and whether it goes on by itself. */
export function WaitCard({ flow }: { flow: FlowView }): ReactElement | null {
  const reason = flow.stateReason;
  if (flow.state !== 'waiting' && reason?.code !== REASON.stopped) {
    return null;
  }
  const byPerson = reason?.on === 'person' || reason?.code === REASON.stopped || movesOnlyByPerson(reason?.code);
  const title = reason?.code === REASON.stopped ? 'Stopped' : (TITLES[reason?.on ?? 'person'] ?? 'Waits');
  const chip = byPerson ? 'needs you' : reason?.on === 'outside' ? 'tried again by itself' : 'goes on by itself';
  return (
    <Box
      sx={{
        mt: 2,
        px: 2,
        py: 1.5,
        border: 1,
        borderColor: 'divider',
        borderLeft: 3,
        borderLeftColor: byPerson ? 'warning.main' : 'divider',
        borderRadius: 1,
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1, flexWrap: 'wrap' }}>
        <Typography sx={{ fontWeight: 600, fontSize: 14 }}>{title}</Typography>
        <Typography variant="caption" color="text.secondary">
          {`since ${localTime(flow.updatedAt)}`}
        </Typography>
        <Chip
          size="small"
          variant="outlined"
          label={chip}
          color={byPerson ? 'warning' : 'default'}
          sx={{ ml: 'auto', flexShrink: 0 }}
        />
      </Box>
      <Typography sx={{ mt: 1, fontSize: 14 }}>{flow.sentence}</Typography>
    </Box>
  );
}
