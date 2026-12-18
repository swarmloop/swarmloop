import { Fragment, type ReactElement } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { PHASES } from '@contract/steps/steps';
import { Segments, type Segment } from '../../../components/ui/progress/segments';
import { phaseLabel } from '../../../lib/format/phase-label';
import { phaseOf } from '../../run';

const CURRENT = 'var(--chart-active)';

/** The phase bar of a running task: one segment each for the phases done, the current one and those left. */
export function StepBar({ step }: { step: string }): ReactElement {
  const at = PHASES.indexOf(phaseOf(step));
  const now = phaseLabel(PHASES[at]);
  const segments: Segment[] = [
    { key: 'done', value: at, color: 'success.main', label: 'phases done' },
    { key: 'current', value: 1, color: CURRENT, label: now, text: `now ${now}` },
    { key: 'left', value: PHASES.length - at - 1, color: 'action.disabled', label: 'phases left' },
  ];
  return (
    <Box sx={{ minWidth: 0 }}>
      <Segments shape="bar" segments={segments} label="Steps" />
      <Box sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 0.75, mt: 0.5 }}>
        {PHASES.map((phase, index) => (
          <Fragment key={phase}>
            {index > 0 ? (
              <Typography variant="caption" color="text.secondary" aria-hidden="true">
                ·
              </Typography>
            ) : null}
            <Typography
              variant="caption"
              data-current={index === at ? 'true' : undefined}
              sx={{ color: index === at ? CURRENT : 'text.secondary' }}
            >
              {phaseLabel(phase)}
            </Typography>
          </Fragment>
        ))}
      </Box>
    </Box>
  );
}
