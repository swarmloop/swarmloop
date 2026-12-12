import type { ReactElement } from 'react';
import type { OverviewTime } from '@contract/api';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { duration, when } from '../../../lib/format/format';
import { figureSx } from '../figure-style';
import { Segments } from '../../../components/ui/progress/segments';

function stateWords(time: OverviewTime): string {
  if (time.finished) return 'done';
  if (time.noEstimate !== null) return `running · ${time.noEstimate}`;
  return time.leftMs === null ? 'running' : `running · about ${duration(time.leftMs)} left`;
}

function TimeBar({ time }: { time: OverviewTime }): ReactElement {
  const color = time.finished ? 'success.main' : 'var(--chart-active)';
  return (
    <>
      {time.percentOfTime === null ? null : (
        <Segments
          shape="bar"
          label="Time"
          segments={[
            {
              key: 'used',
              value: time.elapsedMs ?? 0,
              color,
              label: 'time used',
              text: `${time.percentOfTime}% of the time used`,
            },
            {
              key: 'left',
              value: time.leftMs ?? 0,
              color: 'action.disabled',
              label: 'time left',
              text: time.finished ? 'nothing left' : 'the rest left',
            },
          ]}
        />
      )}
      <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 1, color: 'text.secondary' }}>
        {time.startedAt ? <Typography variant="caption">{`started ${when(time.startedAt)}`}</Typography> : null}
        {time.percentOfTime === null ? null : (
          <Typography variant="caption">{`${time.percentOfTime}% of the time`}</Typography>
        )}
        {time.endAt && time.noEstimate === null ? (
          <Typography variant="caption">{`done ${time.finished ? '' : 'about '}${when(time.endAt)}`}</Typography>
        ) : null}
      </Box>
    </>
  );
}

/** How long the milestone has run, a bar from its start to its expected end, and the end time. */
export function TimeBlock({ time }: { time: OverviewTime }): ReactElement {
  return (
    <Box component="section" aria-label="Time" sx={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
      <Typography variant="subtitle2" component="h2">
        Time
      </Typography>
      {time.startedAt === null || time.elapsedMs === null ? (
        <Typography color="text.secondary">Not started yet</Typography>
      ) : (
        <>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 1.5 }}>
            <Typography variant="h5" component="p" sx={figureSx}>
              {duration(time.elapsedMs)}
            </Typography>
            <Typography color="text.secondary">{stateWords(time)}</Typography>
          </Box>
          <TimeBar time={time} />
        </>
      )}
    </Box>
  );
}
