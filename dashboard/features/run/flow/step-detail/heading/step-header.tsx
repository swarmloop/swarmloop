'use client';

import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import type { commandSummary } from '../../../check-commands';
import type { StepView } from '@contract/api';
import { checksStatusWord } from '../../../check-commands';
import { STEP_HEADING_MARK } from './resume-menu';
import { StepActions } from './step-actions';
import { Description, ModelFigures, VisitMetrics, VisitSelector } from './step-header-parts';

export function StepHeader({
  runKey,
  step,
  runStatus,
  onReplay,
  onResume,
  resumeLabel = 'Resume',
  resumeTip = 'Goes on from where the run stopped',
  resumeMain = true,
  resumeEffect,
  view,
  attempt,
  attempts,
  visit,
  label,
  waited = false,
  shownDuration,
  shownAttempt,
  commands,
  preparing = false,
}: {
  runKey: string;
  step: string;
  runStatus?: string;
  onReplay?: () => void;
  onResume?: () => void;
  resumeLabel?: string;
  resumeTip?: string;
  resumeMain?: boolean;
  resumeEffect?: string;
  view: StepView;
  attempt: number;
  attempts: number;
  visit: StepView['visits'][number] | undefined;
  label: string;
  /** The shown visit is a finished one that waited: it offers Replay. */
  waited?: boolean;
  shownDuration: number;
  shownAttempt: number;
  /** The checks step: how many of the commands that run passed, how many were skipped, and which one took longest. */
  commands?: ReturnType<typeof commandSummary>;
  /** This step is the one the run works on, and it has not recorded a visit yet. */
  preparing?: boolean;
}): ReactElement {
  const server = view.descriptor.kind === 'server';
  const replay = Boolean(onReplay) && step !== 'done' && label !== 'returned';
  const both = replay && Boolean(onResume);
  return (
    <>
      <Box
        {...{ [STEP_HEADING_MARK]: '' }}
        sx={{
          display: 'flex',
          flexWrap: { xs: 'wrap', md: 'nowrap' },
          justifyContent: 'space-between',
          gap: 2,
          minWidth: 0,
        }}
      >
        <StepActions
          step={step}
          runStatus={runStatus}
          state={visit ? checksStatusWord(label, commands) : null}
          replay={replay}
          both={both}
          label={label}
          waited={waited}
          onReplay={onReplay}
          onResume={onResume}
          resumeLabel={resumeLabel}
          resumeTip={resumeTip}
          resumeMain={resumeMain}
          resumeEffect={resumeEffect}
        />
        {view.visits.length > 1 || attempts > 0 ? (
          <VisitSelector view={view} attempt={attempt} runKey={runKey} runStatus={runStatus} step={step} />
        ) : null}
      </Box>
      {visit ? (
        <VisitMetrics
          visit={visit}
          server={server}
          label={label}
          commands={commands}
          shownAttempt={shownAttempt}
          shownDuration={shownDuration}
          lead={
            server || !(view.descriptor.agent || view.descriptor.reviewers) ? null : (
              <ModelFigures descriptor={view.descriptor} visit={visit} />
            )
          }
        />
      ) : (
        <>
          {server ? null : (
            <Typography sx={{ mt: 0.5, fontSize: 12, color: 'text.secondary' }}>
              <Description descriptor={view.descriptor} visit={undefined} />
            </Typography>
          )}
          <Typography color="text.secondary" sx={{ mt: 1 }}>
            {preparing ? 'preparing' : 'This step has not run.'}
          </Typography>
        </>
      )}
    </>
  );
}
