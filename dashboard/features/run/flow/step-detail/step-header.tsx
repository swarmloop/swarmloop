'use client';

import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import type { commandSummary } from '../../check-commands';
import type { StepView } from '@contract/api';
import { Description, ProblemLink, StepActions, VisitMetrics, VisitSelector } from './step-header-parts';

export function StepHeader({
  step,
  runStatus,
  onReplay,
  onResume,
  resumeLabel = 'Resume',
  resumeTip = 'Goes on from where the run stopped',
  view,
  attempt,
  setAttempt,
  follow,
  attempts,
  visit,
  label,
  shownDuration,
  shownAttempt,
  problemId: problem,
  problemCount,
  commands,
  preparing = false,
  slowestPrepared = null,
}: {
  step: string;
  runStatus?: string;
  onReplay?: () => void;
  onResume?: () => void;
  resumeLabel?: string;
  resumeTip?: string;
  view: StepView;
  attempt: number;
  setAttempt: (value: number) => void;
  follow: { current: boolean };
  attempts: number;
  visit: StepView['visits'][number] | undefined;
  label: string;
  shownDuration: number;
  shownAttempt: number;
  /** The `eventId` of the first problem the step recorded. */
  problemId: string | null;
  /** How many problems the step recorded: the number the transcript chip shows. */
  problemCount: number;
  /** The checks step: how many of the commands that run passed, how many were skipped, and which one took longest. */
  commands?: ReturnType<typeof commandSummary>;
  /** This step is the one the run works on, and it has not recorded a visit yet. */
  preparing?: boolean;
  /** The slowest server command between the previous visit's end and this visit's first event. */
  slowestPrepared?: { command: string; ms: number } | null;
}): ReactElement {
  const server = view.descriptor.kind === 'server';
  const replay = Boolean(onReplay) && step !== 'done' && label !== 'returned';
  const both = replay && Boolean(onResume);
  return (
    <>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 2, minWidth: 0 }}>
        <StepActions
          step={step}
          runStatus={runStatus}
          replay={replay}
          both={both}
          label={label}
          onReplay={onReplay}
          onResume={onResume}
          resumeLabel={resumeLabel}
          resumeTip={resumeTip}
        />
        {view.visits.length > 1 || attempts > 0 ? (
          <VisitSelector
            view={view}
            attempt={attempt}
            setAttempt={setAttempt}
            follow={follow}
            runStatus={runStatus}
            step={step}
          />
        ) : null}
      </Box>
      {server ? null : (
        <Typography sx={{ mt: 0.5, fontSize: 12, color: 'text.secondary' }}>
          <Description descriptor={view.descriptor} visit={visit} />
        </Typography>
      )}
      {problem ? <ProblemLink problem={problem} count={problemCount} /> : null}
      {visit ? (
        <VisitMetrics
          visit={visit}
          server={server}
          label={label}
          commands={commands}
          shownAttempt={shownAttempt}
          shownDuration={shownDuration}
          slowestPrepared={slowestPrepared}
        />
      ) : (
        <Typography color="text.secondary" sx={{ mt: 1 }}>
          {preparing ? 'preparing' : 'This step has not run.'}
        </Typography>
      )}
    </>
  );
}
