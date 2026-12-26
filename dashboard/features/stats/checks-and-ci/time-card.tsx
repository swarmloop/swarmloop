import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import { useTheme } from '@mui/material/styles';
import type { ChecksView } from '@contract/views/stats';
import { FigureCard } from '../../../components/ui/cards/figure-card';
import { SeriesChart, SeriesLegend, type ChartLine } from '../../../components/ui/series-chart';
import { hoursMinutes, localDay } from '../../../lib/format/format';
import { CardHead, MONO, ScrollTable, Td, Th } from './card-table';

/** A day as `17 Dec`, from its `YYYY-MM-DD`. */
function dayWords(day: string): string {
  const [year, month, date] = day.split('-').map(Number);
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(new Date(year, month - 1, date));
}

function minutes(ms: number | null): string {
  return ms === null ? '–' : hoursMinutes(ms);
}

function chartLines(days: ChecksView['days']): ChartLine[] {
  return [
    {
      key: 'checks',
      label: 'checks',
      unit: 'min',
      color: 'var(--chart-active)',
      points: days.map((day, x) => ({ x, y: day.checksMs })),
    },
    {
      key: 'ci',
      label: 'CI',
      unit: 'min',
      color: 'var(--chart-axis)',
      dashed: true,
      points: days.map((day, x) => ({ x, y: day.ciMs })),
    },
  ];
}

/** How far past its day's point a tuning's mark stands, in days. */
const AFTER_POINT = 0.2;

/** Half a day of room before the first day and after the last, so the points sit inside the plot. */
const DAY_PADDING = 0.5;

/** A dashed mark at the day of each tuning merged within the chart's days. */
function tuningMarks(view: ChecksView, color: string): { x: number; label: string; color: string }[] {
  return view.tunings.flatMap((tuning) => {
    const day = localDay(new Date(tuning.mergedAt));
    const x = view.days.findIndex((item) => item.day === day);
    return x < 0 ? [] : [{ x: x + AFTER_POINT, label: `tuning, ${dayWords(day)}`, color }];
  });
}

const figureSx = { fontFamily: MONO, fontSize: 22, fontWeight: 500, pr: 6, borderTop: 0, whiteSpace: 'nowrap' };

/** The median time of a run in checks and in CI over 24 hours and 7 days, and the same by day. */
export function TimeCard({ view }: { view: ChecksView }): ReactElement {
  const theme = useTheme();
  const markColor = theme.vars?.palette.primary.main ?? theme.palette.primary.main;
  const { day, week } = view.time;
  const lines = chartLines(view.days);
  const rows = [
    { name: 'Checks', day: day.checksMs, week: week.checksMs },
    { name: 'CI', day: day.ciMs, week: week.ciMs },
  ];
  return (
    <FigureCard component="section" aria-label="Time in checks and CI">
      <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 2, flexWrap: 'wrap' }}>
        <CardHead title="Time in checks and CI">
          How long one run spends there, waiting and repeats included. {day.runs} runs finished in the last 24 hours,{' '}
          {week.runs} in the last 7 days.
        </CardHead>
        <SeriesLegend lines={lines} />
      </Box>
      <ScrollTable label="Median per run" compact>
        <thead>
          <tr>
            <Th name="Median per run" />
            <Th name="Last 24 h" />
            <Th name="Last 7 days" />
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.name}>
              <Td sx={{ fontWeight: 600, pr: 6, borderTop: 0, whiteSpace: 'nowrap' }}>{row.name}</Td>
              <Td sx={figureSx}>{minutes(row.day)}</Td>
              <Td sx={{ ...figureSx, fontWeight: 400, color: 'text.secondary' }}>{minutes(row.week)}</Td>
            </tr>
          ))}
        </tbody>
      </ScrollTable>
      <Box sx={{ mt: 2 }}>
        <SeriesChart
          lines={lines}
          left={{ format: (ms) => `${Math.round(ms / 60_000)} min` }}
          xLabels={view.days.map((item, x) => ({ x, label: dayWords(item.day) }))}
          marks={tuningMarks(view, markColor)}
          fit
          xPadding={DAY_PADDING}
          height={240}
          ariaLabel="Median time per run in checks and CI for each of the last 7 days"
        />
      </Box>
    </FigureCard>
  );
}
