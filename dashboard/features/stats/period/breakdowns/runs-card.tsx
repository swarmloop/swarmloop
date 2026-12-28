'use client';

import { Fragment, type ReactElement } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import type { StatsPage } from '@contract/views/stats';
import { Segments } from '../../../../components/ui/progress/segments';
import { hours, tickSpan, usd } from '../../format';
import { ChartCard } from '../card';

const MONO = { fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' } as const;

/** The count of runs with its split, and the figures of the runs: merged, cost and time of a done run, agent time, limits. */
export function RunsCard({ runs }: Pick<StatsPage, 'runs'>): ReactElement {
  const figures: [string, string][] = [
    ['Merged', String(runs.merged)],
    ['Cost of a done run', runs.doneUsd === null ? '–' : usd(runs.doneUsd)],
    ['Median time of a run', runs.medianMs === null ? '–' : tickSpan(runs.medianMs)],
    ['Agents worked', hours(runs.agentMs)],
    ['Stopped by a usage limit', String(runs.limits)],
  ];
  return (
    <ChartCard stacked title="Runs">
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 1.5 }}>
        <Typography sx={{ ...MONO, fontSize: 26, fontWeight: 600, letterSpacing: '-0.02em', lineHeight: 1.25 }}>
          {runs.total}
        </Typography>
        <Typography variant="body2" color="text.secondary">
          {`${runs.done} done, ${runs.active} in progress, ${runs.failed} failed`}
        </Typography>
      </Box>
      <Box>
        <Segments
          shape="bar"
          segments={[
            { key: 'done', value: runs.done, color: 'var(--chart-done)', label: 'Done' },
            { key: 'active', value: runs.active, color: 'var(--chart-active)', label: 'In progress' },
            { key: 'failed', value: runs.failed, color: 'var(--chart-failed)', label: 'Failed' },
          ]}
        />
      </Box>
      <Box
        component="dl"
        sx={{
          m: 0,
          display: 'grid',
          gridTemplateColumns: 'minmax(0, 1fr) auto',
          '& > dt, & > dd': { py: 0.75, borderTop: 1, borderColor: 'divider', m: 0 },
        }}
      >
        {figures.map(([label, value]) => (
          <Fragment key={label}>
            <Typography component="dt" variant="body2" color="text.secondary">
              {label}
            </Typography>
            <Typography component="dd" sx={{ m: 0, ...MONO, fontWeight: 600, textAlign: 'right' }}>
              {value}
            </Typography>
          </Fragment>
        ))}
      </Box>
    </ChartCard>
  );
}
