import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Link from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import { NEEDS_ANSWERS } from '@contract/reasons/reason-words';
import { REASON } from '@contract/states/run-state';
import { failedTitle, waitTitle } from '@contract/states/wait-titles';
import { awaitedTasks, movesOnlyByPerson } from '@contract/states/waits';
import type { FlowView } from '@contract/api';
import { localTime } from '../../../../lib/format/format';
import { useConversation } from '../../conversation/use-conversation';
import { tabWords } from '../../../../lib/view-paths';
import { useViewUrl } from '../../../../lib/view-url';
import { DependencyGroup } from '../run-screen/header/run-links';
import { FailedWords } from './failed-words';

type Reason = FlowView['stateReason'];

/** What the card says of the run: the title of its code, from the one table of the waits and the failed ends. */
function titleOf(flow: FlowView, awaiting: boolean): string {
  const reason = flow.stateReason;
  if (flow.state === 'failed') return failedTitle(reason?.code);
  return reason?.code === REASON.stopped ? 'Stopped' : (waitTitle(reason?.code, awaiting) ?? 'Waits');
}

/** Whether the run goes on by itself, is tried again by itself, or needs the person. */
function chipOf(reason: Reason | undefined, byPerson: boolean, failed: boolean): string {
  if (failed) return 'with its planner';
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
  const failed = flow.state === 'failed';
  if (!failed && flow.state !== 'waiting' && reason?.code !== REASON.stopped && reason?.code !== REASON.leaving) {
    return null;
  }
  const awaited = awaitedTasks(reason?.code, flow.dependsOn);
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
        borderLeftColor: failed ? 'error.main' : byPerson ? 'warning.main' : 'text.secondary',
        borderRadius: 1,
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1, flexWrap: 'wrap' }}>
        <Typography sx={{ fontWeight: 600, fontSize: 14 }}>{titleOf(flow, awaited.length > 0)}</Typography>
        <Typography variant="caption" color="text.secondary">
          {`since ${localTime(flow.updatedAt)}`}
        </Typography>
        <Box sx={{ width: { xs: '100%', md: 'auto' }, ml: { md: 'auto' } }}>
          <Chip
            size="small"
            variant="outlined"
            label={chipOf(reason, byPerson, failed)}
            sx={{
              height: 22,
              fontSize: 12,
              color: byPerson ? 'warning.main' : 'text.secondary',
              borderColor: byPerson ? 'warning.main' : 'divider',
            }}
          />
        </Box>
      </Box>
      <Typography sx={{ mt: 1, fontSize: 14 }}>{flow.sentence}</Typography>
      {awaited.length > 0 ? (
        <Box sx={{ mt: 1 }}>
          <DependencyGroup label="Waits for" runs={awaited} />
        </Box>
      ) : null}
      {failed ? <FailedWords flow={flow} /> : null}
      <ReasonDetail reason={reason} />
    </Box>
  );
}

/** The card of a finished visit that waited for the planner: the questions the visit asked, as the run's conversation keeps them. It draws nothing until they are read, when the read fails, or when the visit asked none. */
export function WaitedCard({
  runKey,
  step,
  attemptId,
}: {
  runKey: string;
  step: string;
  attemptId: string;
}): ReactElement | null {
  const { view } = useConversation(runKey);
  const asked = (view?.entries ?? []).filter(
    (entry) => entry.kind === 'question' && entry.key.startsWith(`ask-${step}-`) && entry.key.endsWith(`-${attemptId}`),
  );
  if (asked.length === 0) return null;
  return (
    <Box sx={{ mt: 2, px: 2, py: 1.5, border: 1, borderColor: 'divider', borderRadius: 1 }}>
      <Typography sx={{ fontWeight: 600, fontSize: 14 }}>Waited for the planner</Typography>
      {asked.map((entry, index) => (
        <Typography key={entry.key} sx={{ mt: index === 0 ? 0 : 1, fontSize: 14, whiteSpace: 'pre-wrap' }}>
          {entry.text}
        </Typography>
      ))}
    </Box>
  );
}
