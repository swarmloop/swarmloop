import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Link from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import { ERROR_CODES } from '@contract/reasons/error-codes';
import { NEEDS_ANSWERS } from '@contract/reasons/reason-words';
import { REASON } from '@contract/states/run-state';
import { movesOnlyByPerson } from '@contract/states/waits';
import type { FlowView } from '@contract/api';
import { localTime } from '../../../../lib/format/format';
import { tabWords } from '../../../../lib/view-paths';
import { useViewUrl } from '../../../../lib/view-url';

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

/** The titles that say more than the thing a wait is on: a code with its own words. */
const CODE_TITLES: Record<string, string> = {
  [NEEDS_ANSWERS]: 'Waits for your answer',
  [REASON.passedOn]: 'Passed on to you',
  [ERROR_CODES.HOST_UNAVAILABLE]: 'Waits for the code host',
};

type Reason = FlowView['stateReason'];

/** What the card says the run waits for: the words of its code, else of the thing it is on. */
function titleOf(reason: Reason | undefined): string {
  if (reason?.code === REASON.stopped) return 'Stopped';
  return CODE_TITLES[reason?.code ?? ''] ?? TITLES[reason?.on ?? 'person'] ?? 'Waits';
}

/** Whether the run goes on by itself, is tried again by itself, or needs the person. */
function chipOf(reason: Reason | undefined, byPerson: boolean): string {
  if (byPerson) return 'needs you';
  return reason?.on === 'outside' ? 'tried again by itself' : 'goes on by itself';
}

/** What a person can read or do beyond the sentence: the reason of a passed-on run, the link to answer in the Planner. */
function ReasonDetail({ reason }: { reason: Reason | undefined }): ReactElement | null {
  const { go } = useViewUrl();
  if (reason?.code === REASON.passedOn) {
    return (
      <Typography sx={{ mt: 1, px: 1.5, py: 1, fontSize: 13, bgcolor: 'action.hover', borderRadius: 1 }}>
        {reason.message}
      </Typography>
    );
  }
  if (reason?.code !== NEEDS_ANSWERS) return null;
  return (
    <Link
      component="button"
      type="button"
      onClick={() => go({ words: tabWords('planner') })}
      sx={{ mt: 0.5, fontSize: 13 }}
    >
      Answer in Planner →
    </Link>
  );
}

/** The card of what holds the run now: what it waits for, since when, in the words of the run, and whether it goes on by itself. */
export function WaitCard({ flow }: { flow: FlowView }): ReactElement | null {
  const reason = flow.stateReason;
  if (flow.state !== 'waiting' && reason?.code !== REASON.stopped) {
    return null;
  }
  const byPerson = reason?.on === 'person' || reason?.code === REASON.stopped || movesOnlyByPerson(reason?.code);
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
        <Typography sx={{ fontWeight: 600, fontSize: 14 }}>{titleOf(reason)}</Typography>
        <Typography variant="caption" color="text.secondary">
          {`since ${localTime(flow.updatedAt)}`}
        </Typography>
        <Chip
          size="small"
          variant="outlined"
          label={chipOf(reason, byPerson)}
          color={byPerson ? 'warning' : 'default'}
          sx={{ ml: 'auto', flexShrink: 0 }}
        />
      </Box>
      <Typography sx={{ mt: 1, fontSize: 14 }}>{flow.sentence}</Typography>
      <ReasonDetail reason={reason} />
    </Box>
  );
}
