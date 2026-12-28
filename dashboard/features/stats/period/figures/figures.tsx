'use client';

import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Typography from '@mui/material/Typography';
import type { StatsFigure, StatsPage, StatsRangeWord } from '@contract/views/stats';
import { CHART, MONO } from './chart-parts';
import { wholeShare, wholeUsd } from '../../format';
import { count, hoursMinutes, money } from '../../../../lib/format/format';

/** A bucket of the page's chart: one array per figure, read by `figure-chart.tsx` and the small bars. */
type BucketName = Exclude<keyof StatsPage['buckets'], 'keys'>;

interface FigureInfo {
  label: string;
  color: string;
  bucket: BucketName;
  format: (value: number) => string;
  /** The direction in which the new value is worse: a higher cost or a lower first-try share. */
  worse?: 'higher' | 'lower';
}

/** The seven figures of the Stats page, in the order the page shows them. One definition each: name, colour, bucket, format. */
export const FIGURES: Record<StatsFigure, FigureInfo> = {
  spent: { label: 'Spent', color: CHART.money, bucket: 'spent', format: wholeUsd },
  tasks: { label: 'Tasks done', color: CHART.done, bucket: 'tasks', format: count },
  epics: { label: 'Epics done', color: CHART.done, bucket: 'epics', format: count },
  'task-cost': { label: 'Cost of a task', color: CHART.money, bucket: 'taskCost', format: money, worse: 'higher' },
  'task-time': {
    label: 'Time of a task',
    color: CHART.active,
    bucket: 'taskTime',
    format: hoursMinutes,
    worse: 'higher',
  },
  'first-try': {
    label: 'Done at first try',
    color: CHART.done,
    bucket: 'firstTry',
    format: (value) => wholeShare(value, 1),
    worse: 'lower',
  },
  stalls: { label: 'Server stalls', color: CHART.failed, bucket: 'stalls', format: count, worse: 'higher' },
};

export const FIGURE_ORDER: StatsFigure[] = ['spent', 'tasks', 'epics', 'task-cost', 'task-time', 'first-try', 'stalls'];

/** The figure of the period before, under the value: `yesterday` for one day, else `previous N days`. */
function previousLabel(range: StatsRangeWord): string {
  if (range === '1d') {
    return 'yesterday';
  }
  return `previous ${range === '7d' ? 7 : 30} days`;
}

/** True when both values are numbers and the new one is strictly worse in the figure's direction. */
function isWorse(figure: StatsFigure, value: number | null, previous: number | null): boolean {
  const { worse } = FIGURES[figure];
  if (!worse || value === null || previous === null) {
    return false;
  }
  return worse === 'higher' ? value > previous : value < previous;
}

/** A small bar chart of one bucket, full tile width, drawn with no labels. Null and zero buckets have no bar. */
function MiniBars({ values }: { values: (number | null)[] }): ReactElement {
  const max = Math.max(0, ...values.map((value) => value ?? 0));
  return (
    <svg
      aria-hidden
      viewBox={`0 0 ${Math.max(values.length, 1)} 22`}
      preserveAspectRatio="none"
      style={{ display: 'block', width: '100%', height: 22, marginTop: 8 }}
    >
      {values.map((value, index) => {
        const height = max > 0 && value ? (value / max) * 22 : 0;
        return height > 0 ? (
          <rect key={index} x={index + 0.15} y={22 - height} width={0.7} height={height} fill="currentColor" />
        ) : null;
      })}
    </svg>
  );
}

/** The seven figures of the period, each with its small chart and the figure of the period before. A click picks one. */
export function Figures({
  figures,
  buckets,
  range,
  compared,
  selected,
  onSelect,
}: {
  figures: StatsPage['figures'];
  buckets: StatsPage['buckets'];
  range: StatsRangeWord;
  compared: StatsPage['compared'];
  selected: StatsFigure;
  onSelect: (figure: StatsFigure) => void;
}): ReactElement {
  return (
    <Box
      sx={{
        display: 'grid',
        gridTemplateColumns: { xs: 'repeat(2, 1fr)', sm: 'repeat(4, 1fr)', lg: 'repeat(7, 1fr)' },
      }}
    >
      {FIGURE_ORDER.map((figure) => {
        const info = FIGURES[figure];
        const { value, previous } = figures[figure];
        const isPicked = figure === selected;
        const worse = compared && isWorse(figure, value, previous);
        return (
          <ButtonBase
            key={figure}
            aria-pressed={isPicked}
            onClick={() => onSelect(figure)}
            sx={{
              display: 'block',
              textAlign: 'left',
              p: 1.5,
              minWidth: 0,
              minHeight: 40,
              bgcolor: isPicked ? 'surface.selected' : 'background.paper',
              borderRight: '1px solid',
              borderBottom: '1px solid',
              borderColor: 'divider',
              borderTop: '2px solid',
              borderTopColor: isPicked ? info.color : 'transparent',
            }}
          >
            <Typography variant="body2" color="text.secondary">
              {info.label}
            </Typography>
            <Typography sx={{ fontFamily: MONO, fontSize: 22, fontWeight: 600, mt: 0.5 }}>
              {value === null ? '—' : info.format(value)}
            </Typography>
            {compared ? (
              <Box sx={{ mt: 0.5 }}>
                <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                  {previousLabel(range)}
                </Typography>
                <Typography
                  data-worse={worse ? 'true' : undefined}
                  sx={{
                    fontFamily: MONO,
                    fontSize: 13,
                    color: worse ? 'warning.main' : 'text.secondary',
                  }}
                >
                  {previous === null ? '—' : info.format(previous)}
                </Typography>
              </Box>
            ) : null}
            <Box sx={{ color: info.color }}>
              <MiniBars values={buckets[info.bucket]} />
            </Box>
          </ButtonBase>
        );
      })}
    </Box>
  );
}
