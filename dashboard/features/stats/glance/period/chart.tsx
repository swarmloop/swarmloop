import type { ReactElement } from 'react';
import type { OverviewBucket, OverviewPeriod, OverviewRange } from '@contract/api';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { money } from '../../../../lib/format/format';
import { figureSx, periodSentence } from '../format';
import { Placeholders } from '../sections/section-state';

const BAR_AREA_PX = 120;

function Bar({ bucket, max, labelled }: { bucket: OverviewBucket; max: number; labelled: boolean }): ReactElement {
  const share = max > 0 ? bucket.usd / max : 0;
  return (
    <Box sx={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
      <Typography variant="caption" sx={{ ...figureSx, height: 18 }}>
        {bucket.future ? '' : bucket.merged}
      </Typography>
      <Box sx={{ height: BAR_AREA_PX, width: '100%', display: 'flex', alignItems: 'flex-end' }}>
        <Box
          data-testid="period-bar"
          data-future={bucket.future}
          role="img"
          aria-label={`${bucket.label}: ${money(bucket.usd)}, ${bucket.merged} merged`}
          sx={{ width: '100%', height: `${share * 100}%`, bgcolor: 'var(--chart-money)', borderRadius: '2px 2px 0 0' }}
        />
      </Box>
      <Typography variant="caption" color="text.secondary" noWrap sx={{ height: 20, maxWidth: '100%' }}>
        {labelled ? bucket.label : ''}
      </Typography>
    </Box>
  );
}

/** The period in one sentence with its bars of spend and the tasks merged above each. */
export function PeriodChart({
  period,
  range,
}: {
  period: OverviewPeriod | undefined;
  range: OverviewRange | undefined;
}): ReactElement {
  if (period === undefined || range === undefined) {
    return (
      <Box component="section" aria-label="The period" sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        <Placeholders count={1} height={216} testId="period-chart-placeholder" grid={false} />
      </Box>
    );
  }
  const max = Math.max(0, ...period.buckets.map((bucket) => bucket.usd));
  const busiest = period.busiest === null ? null : period.buckets[period.busiest];
  const unit = range === 'day' ? 'hour' : 'day';
  return (
    <Box component="section" aria-label="The period" sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Typography>{periodSentence(period, range)}</Typography>
      <Box sx={{ display: 'flex', gap: range === 'day' ? 0.25 : 0.5 }}>
        {period.buckets.map((bucket, index) => (
          <Bar key={bucket.start} bucket={bucket} max={max} labelled={range !== 'day' || index % 3 === 0} />
        ))}
      </Box>
      <Typography variant="body2" color="text.secondary">
        {`Bars show what was spent each ${unit}; the number above a bar is the tasks merged in it.`}
      </Typography>
      {busiest ? (
        <Typography variant="body2">
          {`Busiest ${unit}: ${busiest.label}, `}
          <Box component="span" sx={{ ...figureSx, color: 'secondary.main' }}>
            {money(busiest.usd)}
          </Box>
        </Typography>
      ) : null}
    </Box>
  );
}
