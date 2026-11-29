'use client';

import type { ComponentProps, Dispatch, ReactElement, ReactNode, SetStateAction } from 'react';
import type { Route } from 'next';
import Link from 'next/link';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Skeleton from '@mui/material/Skeleton';
import Typography from '@mui/material/Typography';
import type { FlowView } from '@contract/api';
import type { PlanRevision } from '@contract/backlog/plan-chat';
import { PHASES, pipelineStepOf } from '@contract/steps/steps';
import { skipTask } from '../../../../lib/endpoints/endpoints';
import { NewRunDialog } from '../../new-run';
import { replaySelection } from '../../status/phases';
import type { useRunFlow } from '../../use-run-flow';
import { FinishedSummary } from './header/finished-summary';
import { StepWindow } from './step-window';
import { TaskLayers } from './task/layers';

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

/** The task layers of a split run, or null for a run with no tasks. */
export function taskLayers(flow: FlowView, now: number, revision: PlanRevision | null): ReactElement | null {
  return flow.tasks?.length ? (
    <TaskLayers
      tasks={flow.tasks}
      now={now}
      revision={revision}
      epic={flow.epic}
      ownUsd={flow.metrics.usd}
      mergeQueue={flow.mergeQueue}
      decisions={flow.decisions}
      onSkip={(taskId) => skipTask(flow.key, taskId)}
    />
  ) : null;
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

/** The pane beside the conversation: the summary of a finished run, and the window of the selected step. */
export function StepPane({
  flow,
  tasks,
  summary,
  selected,
  chip,
  now,
  planRevision,
  onReplay,
  onResume,
}: {
  flow: FlowView;
  tasks: ReactNode;
  summary: boolean;
  selected: string | null;
  chip: { attempts?: number; restartedAt?: string } | undefined;
  now: number;
  planRevision: ComponentProps<typeof StepWindow>['planRevision'];
  onReplay: ComponentProps<typeof StepWindow>['onReplay'];
  onResume: ComponentProps<typeof StepWindow>['onResume'];
}): ReactElement {
  return (
    <Box sx={{ flex: 1, minWidth: 0, width: '100%' }}>
      {summary ? <FinishedSummary flow={flow} tasks={tasks} /> : null}
      {selected ? (
        <StepWindow
          flow={flow}
          step={selected}
          attempts={chip?.attempts ?? 0}
          restartedAt={chip?.restartedAt}
          now={now}
          planRevision={planRevision}
          onReplay={onReplay}
          onResume={onResume}
        />
      ) : null}
    </Box>
  );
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
