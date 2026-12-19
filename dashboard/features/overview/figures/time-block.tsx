import type { ReactElement, ReactNode } from 'react';
import type { OverviewTime } from '@contract/api';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { aboutSpan, spanWords, weekdayTime } from '../../../lib/format/format';
import { CardLabel } from '../../../components/ui/cards/card-label';
import { FigureCard } from '../../../components/ui/cards/figure-card';
import { FigureText } from '../../../components/ui/cards/figure-text';
import { figureSx } from '../figure-style';
import { Segments } from '../../../components/ui/progress/segments';

function stateWords(time: OverviewTime): ReactNode {
  if (time.finished) return 'done';
  if (time.noEstimate !== null) return `running · ${time.noEstimate}`;
  if (time.leftMs === null) return 'running';
  return (
    <>
      {'running · about '}
      <Box component="strong" sx={{ ...figureSx, fontWeight: 600, color: 'text.primary' }}>
        {aboutSpan(time.leftMs)}
      </Box>
      {' left'}
    </>
  );
}

function TimeBar({ time }: { time: OverviewTime }): ReactElement {
  const color = time.finished ? 'var(--chart-done)' : 'var(--chart-active)';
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
              color: 'divider',
              label: 'time left',
              text: time.finished ? 'nothing left' : 'the rest left',
            },
          ]}
        />
      )}
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: 'minmax(0, 1fr)',
          gap: 0.5,
          color: 'text.secondary',
          '@container (min-width: 600px)': { gridTemplateColumns: 'minmax(0, 1fr) auto minmax(0, 1fr)' },
          '& > :last-child': { '@container (min-width: 600px)': { textAlign: 'right' } },
        }}
      >
        <Typography variant="caption">{time.startedAt ? `started ${weekdayTime(time.startedAt)}` : ''}</Typography>
        <Typography variant="caption">
          {time.percentOfTime === null ? '' : `${time.percentOfTime}% of the time`}
        </Typography>
        <Typography variant="caption">
          {time.endAt && time.noEstimate === null
            ? `done ${time.finished ? '' : 'about '}${weekdayTime(time.endAt)}`
            : ''}
        </Typography>
      </Box>
    </>
  );
}

/** How long the milestone has run, a bar from its start to its expected end, and the end time. */
export function TimeBlock({ time }: { time: OverviewTime }): ReactElement {
  return (
    <FigureCard component="section" aria-label="Time" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      <CardLabel component="h2">Time</CardLabel>
      {time.startedAt === null || time.elapsedMs === null ? (
        <Typography color="text.secondary">Not started yet</Typography>
      ) : (
        <>
          <FigureText figure={spanWords(time.elapsedMs)} words={stateWords(time)} mono={false} />
          <TimeBar time={time} />
        </>
      )}
    </FigureCard>
  );
}
