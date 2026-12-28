'use client';

import type { ReactElement } from 'react';
import type { StatsFigure, StatsPage } from '@contract/views/stats';
import { CHART, roundedTop } from '../../charts/chart-parts';
import { dayMonth, hourLabel, ticks, tickSpan, wholeUsd } from '../../format';
import { count, money } from '../../../../lib/format/format';
import { FIGURES } from './figures';

export const HEIGHT = 220;
export const PAD = { top: 10, right: 8, bottom: 26, left: 56 };
const HOUR_MS = 3_600_000;

export type AxisKind = 'money' | 'time' | 'share' | 'count';

/** The axis steps of a figure, from 0 to at least `max`. The share axis is fixed at 0, 50% and 100%. */
export function axisValues(kind: AxisKind, max: number): number[] {
  if (kind === 'share') {
    return [0, 0.5, 1];
  }
  if (kind === 'time') {
    return ticks(max / HOUR_MS, { count: 2 }).map((value) => Math.round(value * HOUR_MS));
  }
  return ticks(max, { count: 2, whole: kind === 'count' });
}

function axisLabel(kind: AxisKind, value: number): string {
  if (value === 0) {
    return '0';
  }
  if (kind === 'share') {
    return `${Math.round(value * 100)}%`;
  }
  if (kind === 'time') {
    return tickSpan(value);
  }
  if (kind === 'money') {
    return Number.isInteger(value) ? wholeUsd(value) : money(value);
  }
  return count(value);
}

/** The plot's measures and the value-to-y mapping that the axis, the bars and the line share. */
export interface Scale {
  plotHeight: number;
  band: number;
  barWidth: number;
  y: (value: number) => number;
}

/** The gridlines and value labels of the y axis, and the baseline. */
export function YAxis({
  kind,
  axis,
  scale,
  width,
}: {
  kind: AxisKind;
  axis: number[];
  scale: Scale;
  width: number;
}): ReactElement {
  return (
    <>
      {axis.map((value) => (
        <g key={value}>
          <line x1={PAD.left} x2={width - PAD.right} y1={scale.y(value)} y2={scale.y(value)} stroke={CHART.grid} />
          <text
            x={PAD.left - 8}
            y={scale.y(value)}
            textAnchor="end"
            dominantBaseline="middle"
            fontSize={11}
            fill={CHART.axis}
          >
            {axisLabel(kind, value)}
          </text>
        </g>
      ))}
      <line
        x1={PAD.left}
        x2={width - PAD.right}
        y1={scale.y(0)}
        y2={scale.y(0)}
        stroke={CHART.axis}
        strokeOpacity={0.6}
      />
    </>
  );
}

/** The x labels: every third hour, or for days a step counted back from the last day, so the last day always shows. */
export function XLabels({
  keys,
  unit,
  scale,
  plotWidth,
}: {
  keys: string[];
  unit: StatsPage['unit'];
  scale: Scale;
  plotWidth: number;
}): ReactElement {
  const step = Math.max(1, Math.ceil(keys.length / Math.max(2, Math.floor(plotWidth / 64))));
  return (
    <>
      {keys.map((key, index) => {
        const shown = unit === 'hour' ? index % 3 === 0 : (keys.length - 1 - index) % step === 0;
        return shown ? (
          <text
            key={key}
            x={PAD.left + index * scale.band + scale.band / 2}
            y={HEIGHT - 8}
            textAnchor="middle"
            fontSize={11}
            fill={CHART.axis}
          >
            {unit === 'hour' ? hourLabel(key) : dayMonth(key)}
          </text>
        ) : null;
      })}
    </>
  );
}

/** The bars in the figure's colour, and a hit rect per bucket. A pickable figure's rects are buttons. */
export function Bars({
  figure,
  pickable,
  keys,
  values,
  unit,
  scale,
  picked,
  dimmed,
  onHover,
  onPick,
}: {
  figure: StatsFigure;
  pickable: boolean;
  keys: string[];
  values: (number | null)[];
  unit: StatsPage['unit'];
  scale: Scale;
  picked: string | null;
  dimmed: (index: number) => boolean;
  onHover: (index: number | null) => void;
  onPick: (key: string) => void;
}): ReactElement {
  const info = FIGURES[figure];
  return (
    <>
      {keys.map((key, index) => {
        const value = values[index] ?? null;
        const x = PAD.left + index * scale.band + (scale.band - scale.barWidth) / 2;
        const when = unit === 'day' ? dayMonth(key) : hourLabel(key);
        return (
          <g key={key} opacity={dimmed(index) ? 0.4 : 1}>
            {value !== null && value > 0 ? (
              <path
                d={roundedTop(x, scale.y(value), scale.barWidth, Math.max(scale.y(0) - scale.y(value), 1), 4)}
                fill={info.color}
              />
            ) : null}
            <rect
              data-testid={`bar-${key}`}
              x={PAD.left + index * scale.band}
              y={PAD.top}
              width={scale.band}
              height={scale.plotHeight}
              fill="transparent"
              tabIndex={0}
              role={pickable ? 'button' : 'img'}
              aria-pressed={pickable ? picked === key : undefined}
              aria-label={`${when}: ${value === null ? '—' : info.format(value)}`}
              onPointerEnter={() => onHover(index)}
              onFocus={() => onHover(index)}
              onBlur={() => onHover(null)}
              onClick={pickable ? () => onPick(key) : undefined}
              onKeyDown={
                pickable
                  ? (event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        onPick(key);
                      }
                    }
                  : undefined
              }
              style={{ outline: 'none', cursor: pickable ? 'pointer' : 'default' }}
            />
          </g>
        );
      })}
    </>
  );
}
