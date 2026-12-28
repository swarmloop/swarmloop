'use client';

import type { ReactElement } from 'react';
import { useState } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import type { StatsFigure, StatsPage } from '@contract/views/stats';
import { CHART, ChartTip, TipRow, useWidth } from '../../charts/chart-parts';
import { dayMonth, hourLabel } from '../../format';
import { FIGURES } from './figures';
import { Bars, HEIGHT, PAD, XLabels, YAxis, axisValues, type AxisKind, type Scale } from './figure-chart-marks';

/** The figures whose bars a click picks. */
const PICKABLE: StatsFigure[] = ['tasks', 'epics', 'task-cost', 'task-time', 'first-try'];
/** The figures with a dashed line at the value of the whole period. */
const PERIOD_LINE: StatsFigure[] = ['task-cost', 'task-time', 'first-try'];

const AXIS: Record<StatsFigure, AxisKind> = {
  spent: 'money',
  tasks: 'count',
  epics: 'count',
  'task-cost': 'money',
  'task-time': 'time',
  'first-try': 'share',
  stalls: 'count',
};

const CLICK = { day: 'Click a day', hour: 'Click an hour' };
const THAT = { day: 'that day', hour: 'that hour' };
const IN = { day: 'on that day', hour: 'in that hour' };

/** The sentence of the dashed line, or nothing without a value. */
function periodLine(noun: string, value: string | null): string {
  return value === null ? '' : ` The dashed line is the ${noun} of the whole period, ${value}.`;
}

/** The caption under the chart, by the figure and the unit of its buckets. */
function caption(figure: StatsFigure, unit: StatsPage['unit'], value: string | null): string {
  const captions: Record<StatsFigure, string> = {
    spent: `Every model call of the ${unit === 'day' ? 'day' : 'hour'}, epics and the planner included.`,
    tasks: `${CLICK[unit]} to see its tasks in the table below. Each bar counts the done tasks that started ${IN[unit]}.`,
    epics: `${CLICK[unit]} to see its epics in the table below. Each bar counts the done epics that started ${IN[unit]}.`,
    'task-cost': `${CLICK[unit]} to see its tasks in the table below. Each bar is the median of ${THAT[unit]}.${periodLine('median', value)}`,
    'task-time': `${CLICK[unit]} to see its tasks in the table below. Each bar is the median of ${THAT[unit]}.${periodLine('median', value)}`,
    'first-try': `${CLICK[unit]} to see its tasks in the table below. Each bar is the share of ${THAT[unit]}'s done tasks that nothing sent back.${periodLine('share', value)}`,
    stalls: `Each bar counts the server stalls that started ${IN[unit]}.`,
  };
  return captions[figure];
}

/** The axis, bars, dashed line and hover tip of one figure's buckets. */
function ChartBody({
  figure,
  unit,
  keys,
  values,
  value,
  selected,
  onSelect,
}: {
  figure: StatsFigure;
  unit: StatsPage['unit'];
  keys: string[];
  values: (number | null)[];
  value: number | null;
  selected: string | null;
  onSelect: (key: string | null) => void;
}): ReactElement {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const kind = AXIS[figure];
  const info = FIGURES[figure];
  const pickable = PICKABLE.includes(figure);
  const periodValue = PERIOD_LINE.includes(figure) ? value : null;
  const picked = pickable ? selected : null;
  const max = Math.max(0, ...values.map((item) => item ?? 0), periodValue ?? 0);
  const axis = axisValues(kind, max);
  const top = axis[axis.length - 1];
  const plotWidth = Math.max(width - PAD.left - PAD.right, 1);
  const plotHeight = HEIGHT - PAD.top - PAD.bottom;
  const band = plotWidth / Math.max(keys.length, 1);
  const scale: Scale = {
    plotHeight,
    band,
    barWidth: Math.max(2, Math.min(28, band * 0.68)),
    y: (item: number): number => PAD.top + plotHeight - (item / top) * plotHeight,
  };
  /** The hovered bar stands out; without a hover, the picked one does. Everything else is dimmed. */
  const isEmphasised = (index: number): boolean => (hover !== null ? hover === index : picked === keys[index]);
  const dimmed = (index: number): boolean => (hover !== null || picked !== null) && !isEmphasised(index);
  const pick = (key: string): void => onSelect(picked === key ? null : key);
  const hovered = hover === null ? null : (values[hover] ?? null);
  return (
    <Box ref={ref} sx={{ position: 'relative' }} onPointerLeave={() => setHover(null)}>
      <svg
        width={width}
        height={HEIGHT}
        role="img"
        aria-label={`${info.label} by ${unit}`}
        style={{ display: 'block' }}
      >
        <YAxis kind={kind} axis={axis} scale={scale} width={width} />
        <Bars
          figure={figure}
          pickable={pickable}
          keys={keys}
          values={values}
          unit={unit}
          scale={scale}
          picked={picked}
          dimmed={dimmed}
          onHover={setHover}
          onPick={pick}
        />
        <XLabels keys={keys} unit={unit} scale={scale} plotWidth={plotWidth} />
        {periodValue !== null ? (
          <line
            data-testid="period-line"
            x1={PAD.left}
            x2={width - PAD.right}
            y1={scale.y(periodValue)}
            y2={scale.y(periodValue)}
            stroke={CHART.axis}
            strokeWidth={2}
            strokeDasharray="5 4"
          />
        ) : null}
      </svg>
      {hover !== null ? (
        <ChartTip
          x={PAD.left + hover * band + band / 2}
          y={PAD.top}
          width={width}
          title={unit === 'day' ? dayMonth(keys[hover]) : hourLabel(keys[hover])}
        >
          <TipRow value={hovered === null ? '—' : info.format(hovered)} label={info.label} />
        </ChartTip>
      ) : null}
    </Box>
  );
}

/** The largest bucket above zero, or null when no bucket is above zero. */
function highest(keys: string[], values: (number | null)[]): { key: string; value: number } | null {
  let best: { key: string; value: number } | null = null;
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (value !== null && value > 0 && (best === null || value > best.value)) {
      best = { key: keys[index], value };
    }
  }
  return best;
}

/** The large chart of one figure by day or by hour: its title, the Highest line, the chart and its caption. No card around it. */
export function FigureChart({
  figure,
  buckets,
  unit,
  value,
  selected,
  onSelect,
}: {
  figure: StatsFigure;
  buckets: StatsPage['buckets'];
  unit: StatsPage['unit'];
  /** The figure's value for the whole period: the dashed line, where the figure has one. */
  value: number | null;
  /** The picked bucket key, or null. Only the pickable figures use it. */
  selected: string | null;
  /** Picks a bucket key, or clears the pick with null. */
  onSelect: (key: string | null) => void;
}): ReactElement {
  const info = FIGURES[figure];
  const values = buckets[info.bucket];
  const best = highest(buckets.keys, values);
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }}>
      <Box sx={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 2, flexWrap: 'wrap' }}>
        <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
          {`${info.label} by ${unit === 'day' ? 'day' : 'hour'}`}
        </Typography>
        {best === null ? null : (
          <Typography variant="body2" color="text.secondary">
            {`Highest ${unit === 'day' ? `on ${dayMonth(best.key)}` : `at ${hourLabel(best.key)}`}: ${info.format(best.value)}`}
          </Typography>
        )}
      </Box>
      {best === null ? (
        <Typography variant="body2" color="text.secondary">
          Nothing to show for this period.
        </Typography>
      ) : null}
      <ChartBody
        figure={figure}
        unit={unit}
        keys={buckets.keys}
        values={values}
        value={value}
        selected={selected}
        onSelect={onSelect}
      />
      <Typography variant="body2" color="text.secondary">
        {caption(figure, unit, value === null ? null : info.format(value))}
      </Typography>
    </Box>
  );
}
