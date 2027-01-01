import type { ReactElement, ReactNode } from 'react';
import type { OverviewTime } from '@contract/api';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { aboutSpan, spanWords, weekdayTime } from '../../../lib/format/format';
import { useCountedTime } from '../../../lib/format/counted-time';
import { CardLabel } from '../../../components/ui/cards/card-label';
import { FigureCard } from '../../../components/ui/cards/figure-card';
import { FigureText } from '../../../components/ui/cards/figure-text';
import { Segments } from '../../../components/ui/progress/segments';

function stateWords(time: OverviewTime, paused: boolean): ReactNode {
  const state = paused ? 'paused' : 'running';
  if (time.finished) return 'done';
  if (time.noEstimate !== null) return `${state} · ${time.noEstimate}`;
  if (time.leftMs === null) return state;
  return `${state} · about ${aboutSpan(time.leftMs)} left`;
}

function TimeBar({ time, paused }: { time: OverviewTime; paused: boolean }): ReactElement {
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
          {time.endAt && time.noEstimate === null && (time.finished || !paused)
            ? `done ${time.finished ? '' : 'about '}${weekdayTime(time.endAt)}`
            : ''}
        </Typography>
      </Box>
    </>
  );
}

/**
 * How long the milestone has run, a bar from its start to its expected end, and the end time. In a paused backlog it says
 * paused, keeps the time left as sent and names no end time.
 */
export function TimeBlock({ time: sent, paused }: { time: OverviewTime; paused: boolean }): ReactElement {
  const time = useCountedTime(sent, paused);
  return (
    <FigureCard component="section" aria-label="Time" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      <CardLabel component="h2">Time</CardLabel>
      {time.startedAt === null || time.elapsedMs === null ? (
        <Typography color="text.secondary">Not started yet</Typography>
      ) : (
        <>
          <FigureText figure={spanWords(time.elapsedMs)} words={stateWords(time, paused)} mono={false} />
          <TimeBar time={time} paused={paused} />
        </>
      )}
    </FigureCard>
  );
}
