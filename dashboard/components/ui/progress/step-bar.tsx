import { Fragment, type ReactElement, type ReactNode } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { PHASES, type PhaseName } from '@contract/steps/steps';
import { Segments, type Segment } from './segments';

const CURRENT = 'var(--chart-active)';

/** How a stage is named in the step line of a running task. */
const STAGE_WORDS: Record<PhaseName, string> = {
  planning: 'plan',
  implementation: 'implement',
  checks: 'checks',
  'code-review': 'three reviews',
  ci: 'merge',
};

interface StepBarProps {
  /** The stage the task is in now. */
  phase: PhaseName;
  /** Drawn at the end of the stage words, after a dot. */
  children?: ReactNode;
}

/** The stage bar of a running task: the stages done, the current one and those left, with the stage words under it. */
export function StepBar({ phase, children }: StepBarProps): ReactElement {
  const at = PHASES.indexOf(phase);
  const now = STAGE_WORDS[phase];
  const segments: Segment[] = [
    { key: 'done', value: at, color: 'var(--chart-done)', label: 'phases done' },
    { key: 'current', value: 1, color: CURRENT, label: now, text: `now ${now}` },
    { key: 'left', value: PHASES.length - at - 1, color: 'divider', label: 'phases left' },
  ];
  return (
    <Box sx={{ minWidth: 0 }}>
      <Segments shape="bar" segments={segments} label="Steps" />
      <Box
        sx={{
          display: 'flex',
          flexWrap: 'wrap',
          columnGap: 0.5,
          mt: 1,
          '& .MuiTypography-caption': { fontSize: '0.8125rem' },
        }}
      >
        {PHASES.map((name, index) => (
          <Fragment key={name}>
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
              {STAGE_WORDS[name]}
            </Typography>
          </Fragment>
        ))}
        {children ? (
          <>
            <Typography variant="caption" color="text.secondary" aria-hidden="true">
              ·
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {children}
            </Typography>
          </>
        ) : null}
      </Box>
    </Box>
  );
}
