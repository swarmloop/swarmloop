import type { ReactElement } from 'react';
import type { OverviewUnits } from '@contract/api';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { money } from '../../../../lib/format/format';
import { epicSize, figureSx, longDuration } from '../format';
import { Placeholders } from '../sections/section-state';

function Line({ words, value }: { words: string; value: string }): ReactElement {
  return (
    <Typography variant="body2" sx={{ display: 'flex', justifyContent: 'space-between', gap: 1 }}>
      <span>{words}</span>
      <Box component="span" sx={figureSx}>
        {value}
      </Box>
    </Typography>
  );
}

/** Tasks and epics merged in the range: how many, and what they cost and take. */
export function Units({ units }: { units: OverviewUnits | undefined }): ReactElement {
  return (
    <Box component="section" aria-label="Tasks and epics" sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Typography variant="subtitle2" component="h2">
        Tasks and epics
      </Typography>
      {units === undefined ? (
        <Placeholders count={2} height={110} testId="units-placeholder" grid={false} />
      ) : (
        <>
          <Box role="group" aria-label="Tasks merged">
            <Typography>{`${units.tasks.count} tasks merged`}</Typography>
            <Line words="Average cost" value={money(units.tasks.averageUsd)} />
            <Line words="Median cost" value={money(units.tasks.medianUsd)} />
            <Line words="Median time" value={longDuration(units.tasks.medianMs)} />
          </Box>
          <Box role="group" aria-label="Epics merged">
            <Typography>{`${units.epics.count} epics merged, ${epicSize(units.epics.medianTasks)}`}</Typography>
            <Line words="Average cost with all its tasks" value={money(units.epics.averageUsd)} />
            <Line words="Median cost" value={money(units.epics.medianUsd)} />
            <Line words="Median time" value={longDuration(units.epics.medianMs)} />
          </Box>
        </>
      )}
    </Box>
  );
}
