'use client';

import type { Dispatch, ReactElement, SetStateAction } from 'react';
import type { Route } from 'next';
import Link from 'next/link';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Skeleton from '@mui/material/Skeleton';
import Typography from '@mui/material/Typography';
import type { FlowView } from '@contract/api';
import { PHASES, pipelineStepOf } from '@contract/steps/steps';
import { NewRunDialog } from '../../new-run';
import { replaySelection } from '../../status/phases';
import type { useRunFlow } from '../../use-run-flow';

type Pending = ReturnType<typeof useRunFlow>['pending'];

/** The run is not loaded yet: the error with a Retry, or a skeleton. */
export function MissingFlow({ error, reload }: { error: string | null; reload: () => void }): ReactElement {
  return error ? (
    <Box>
      <Typography color="error">{`The run could not be loaded: ${error}`}</Typography>
      <Button onClick={reload} sx={{ mt: 1 }}>
        Retry
      </Button>
    </Box>
  ) : (
    <Box aria-label="Loading the run">
      <Skeleton variant="text" width={320} height={40} />
      <Skeleton variant="rounded" height={120} sx={{ mt: 1 }} />
    </Box>
  );
}

export function ParentLink({ parentKey }: { parentKey: string }): ReactElement {
  return (
    <Typography variant="body2" sx={{ mb: 1 }}>
      Subtask of <Link href={`/runs/${encodeURIComponent(parentKey)}` as Route}>{parentKey}</Link>
    </Typography>
  );
}

/** Whether the run works on another step than the one chosen for replay, and which phases the replay dialog preselects. */
export function replayFacts(
  flow: FlowView,
  replay: string | null,
): { runningElsewhere: boolean; choice: ReturnType<typeof replaySelection> | null } {
  const runningElsewhere =
    flow.status === 'running' && replay !== null && pipelineStepOf(flow.currentStep) !== pipelineStepOf(replay);
  const launches = flow.launches ?? [];
  const original = launches.find((launch) => launch.fromStep === null)?.phases ?? [...PHASES];
  const latest = launches.at(-1)?.phases ?? original;
  return { runningElsewhere, choice: replay ? replaySelection(original, latest, replay) : null };
}

/** The dialog that starts a replay: the chosen step is its title, and its answer waits for the confirmation. */
export function ReplayDialog({
  flow,
  replay,
  pending,
  choice,
  setFlow,
  setReplay,
  setPending,
}: {
  flow: FlowView;
  replay: string | null;
  pending: Pending;
  choice: ReturnType<typeof replayFacts>['choice'];
  setFlow: Dispatch<SetStateAction<FlowView | null>>;
  setReplay: Dispatch<SetStateAction<string | null>>;
  setPending: Dispatch<SetStateAction<Pending>>;
}): ReactElement {
  return (
    <NewRunDialog
      key={replay ?? 'closed'}
      open={replay !== null && pending === null}
      title={replay ?? 'New run'}
      selected={choice?.selected}
      locked={choice?.locked}
      lockedProjects={flow.projects ?? []}
      runKey={flow.key}
      onProjects={(projects) => setFlow((current) => (current ? { ...current, projects } : current))}
      onClose={() => setReplay(null)}
      onSubmit={(prompt, phases, attachments) => {
        if (replay) {
          setPending({ prompt, phases, attachments });
        }
        return Promise.resolve(replay ? 'hold' : undefined);
      }}
    />
  );
}
