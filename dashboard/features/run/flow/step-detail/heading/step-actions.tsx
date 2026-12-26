'use client';

import type { ReactElement } from 'react';
import Undo from '@mui/icons-material/Undo';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { statusColor } from '../../../../../lib/appearance/theme';
import { stepState } from '@contract/states/step-state';
import { toneColor } from '../../../../../components/ui/status/tone-color';
import { stepLabel } from '../../../status/phases';
import { ResumeMenu } from './resume-menu';

/** A waiting step is neutral: what it waits for is on the status card, and a person is asked there. */
const stateColor = (state: string): string => {
  if (state === 'waiting') return 'text.secondary';
  return state === 'returned' ? toneColor(stepState(state, null).tone) : statusColor(state);
};

/** The dot before the state word of the chip. */
function StateDot(): ReactElement {
  return (
    <Box
      component="span"
      sx={{ width: 7, height: 7, borderRadius: '50%', bgcolor: 'currentcolor', ml: '8px !important' }}
    />
  );
}

/** The mark before the state word: the return arrow, no mark for a waiting step, else the dot. */
function chipIcon(state: string): ReactElement | undefined {
  if (state === 'returned') return <Undo />;
  return state === 'waiting' ? undefined : <StateDot />;
}

/** The step name with its state chip, the failed word of the run, and the Retry / Run again and Resume buttons. */
export function StepActions({
  step,
  runStatus,
  state,
  replay,
  both,
  label,
  onReplay,
  onResume,
  resumeLabel,
  resumeTip,
  resumeMain = true,
  resumeEffect,
}: {
  step: string;
  runStatus?: string;
  /** The state word of the shown visit; none while the step has not run. */
  state: string | null;
  replay: boolean;
  both: boolean;
  label: string;
  onReplay?: () => void;
  onResume?: () => void;
  resumeLabel: string;
  resumeTip: string;
  /** Resume is the main button; false puts it in the step menu. */
  resumeMain?: boolean;
  /** What pressing Resume does, said under its label in the step menu. */
  resumeEffect?: string;
}): ReactElement {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, flexShrink: 0 }}>
      <Typography sx={{ fontSize: 20, fontWeight: 600, lineHeight: 1.3 }}>{stepLabel(step)}</Typography>
      {state ? (
        <Chip
          size="small"
          icon={chipIcon(state)}
          label={state}
          sx={{
            color: stateColor(state),
            bgcolor: 'color-mix(in srgb, currentcolor 14%, transparent)',
            '& .MuiChip-icon': { color: 'inherit' },
          }}
        />
      ) : null}
      {!step.startsWith('code-review-') && runStatus === 'failed' ? (
        <Typography sx={{ fontSize: 12, color: statusColor(runStatus) }}>{runStatus}</Typography>
      ) : null}
      {replay ? (
        <Tooltip describeChild title="Starts this step again from the beginning">
          <Button
            size="small"
            variant={both || runStatus === 'waiting' ? 'outlined' : 'contained'}
            sx={{ '&.MuiButton-outlined': { borderColor: 'divider' } }}
            onClick={onReplay}
          >
            {label === 'failed' ? 'Retry' : 'Run again'}
          </Button>
        </Tooltip>
      ) : null}
      {onResume && resumeMain ? (
        <Box sx={{ flexBasis: { xs: '100%', md: 'auto' } }}>
          <Tooltip describeChild title={resumeTip}>
            <Button size="small" variant="contained" onClick={onResume}>
              {resumeLabel}
            </Button>
          </Tooltip>
        </Box>
      ) : null}
      {onResume && !resumeMain ? (
        <ResumeMenu label={resumeLabel} tip={resumeTip} effect={resumeEffect} onResume={onResume} />
      ) : null}
    </Box>
  );
}
