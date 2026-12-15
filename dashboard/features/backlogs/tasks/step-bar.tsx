import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { PHASES } from '@contract/steps/steps';
import { Segments, type Segment } from '../../../components/ui/progress/segments';
import { phaseLabel } from '../../../lib/format/phase-label';
import { phaseOf } from '../../run';

const CURRENT = 'var(--chart-active)';

/** The phase bar of a running task: one segment per phase, the phases before the current one done, the rest left. */
export function StepBar({ step }: { step: string }): ReactElement {
  const at = PHASES.indexOf(phaseOf(step));
  const colorOf = (index: number): string => (index < at ? 'success.main' : index === at ? CURRENT : 'action.disabled');
  const segments: Segment[] = PHASES.map((phase, index) => ({
    key: phase,
    value: 1,
    color: colorOf(index),
    label: phaseLabel(phase),
    text: `${phaseLabel(phase)} ${index < at ? 'done' : index === at ? 'now' : 'left'}`,
  }));
  return (
    <Box sx={{ minWidth: 0, flex: '1 1 160px', maxWidth: 360 }}>
      <Segments shape="bar" segments={segments} label="Steps" />
      <Box sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 1, mt: 0.5 }}>
        {PHASES.map((phase, index) => (
          <Typography
            key={phase}
            variant="caption"
            data-current={index === at ? 'true' : undefined}
            sx={{ color: index === at ? CURRENT : 'text.secondary' }}
          >
            {phaseLabel(phase)}
          </Typography>
        ))}
      </Box>
    </Box>
  );
}
