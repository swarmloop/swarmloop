'use client';

import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import { useTheme, type SxProps, type Theme } from '@mui/material/styles';

/** One named line of a chart, with its unit; a point with no `y` is not drawn. */
export interface ChartLine {
  key: string;
  label: string;
  unit: string;
  color: string;
  points: { x: number; y: number | null }[];
  dashed?: boolean;
  /** The axis the line is scaled to; the left one when not given. */
  axis?: 'left' | 'right';
  /** The stroke width of the line, 2 when not given. */
  width?: number;
}

/** A dashed vertical line at `x` with its label at the top, in the axis colour unless it has its own. */
interface ChartMark {
  x: number;
  label: string;
  color?: string;
}

/** The value labels of one y axis. */
interface ChartLabel {
  format: (value: number) => string;
  title?: string;
  /** The smallest value the top of the axis may take. */
  floor?: number;
}

const AXIS_COLOR = 'var(--chart-axis)';
const WIDTH = 640;
const VIEW_HEIGHT = 160;
const DASH = '7 4';
/** The width of a character of a 11 px label, for keeping a label inside the drawing. */
const CHAR_WIDTH = 6.2;
/** The room kept right of the plot for the last x label, which is centred on the plot's end. */
const LABEL_EDGE = 28;
/** The room kept between two x labels. */
const LABEL_GAP = 8;

/** An axis value, with the zero of an axis as a plain `0`. */
function axisValue(value: number, label: ChartLabel): string {
  return value === 0 ? '0' : label.format(value);
}

/** The largest y of the lines on an axis, never below the label's floor. */
function axisMax(lines: ChartLine[], label: ChartLabel): number {
  const values = lines.flatMap((line) => line.points.map((point) => point.y ?? 0));
  return Math.max(label.floor ?? 0, ...values) || 1;
}

/** The legend of a chart: one entry per line, a solid or dashed swatch and its label. */
export function SeriesLegend({ lines, sx }: { lines: ChartLine[]; sx?: SxProps<Theme> }): React.ReactElement {
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2, fontSize: 12, color: 'text.secondary', ...sx }}>
      {lines.map((line) => (
        <span key={line.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <i
            style={
              line.dashed
                ? { width: 18, height: 0, borderTop: `3px dashed ${line.color}`, display: 'inline-block' }
                : { width: 18, height: 3, background: line.color, display: 'inline-block' }
            }
          />
          {line.label}
        </span>
      ))}
    </Box>
  );
}

/** The drawing of one line: a polyline, or a dot for each point of a line of one point. */
function DrawnLine({
  line,
  x,
  y,
}: {
  line: ChartLine;
  x: (value: number) => number;
  y: (value: number) => number;
}): React.ReactElement | null {
  const drawn = line.points.filter((point): point is { x: number; y: number } => point.y !== null);
  if (drawn.length === 0) {
    return null;
  }
  if (drawn.length === 1) {
    return <circle cx={x(drawn[0].x)} cy={y(drawn[0].y)} r="4" fill={line.color} data-unit={line.unit} />;
  }
  return (
    <polyline
      fill="none"
      stroke={line.color}
      strokeWidth={line.width ?? 2}
      strokeDasharray={line.dashed ? DASH : undefined}
      data-unit={line.unit}
      points={drawn.map((point) => `${x(point.x)},${y(point.y)}`).join(' ')}
    />
  );
}

/** The width of the element the chart is drawn in, once it is measured; `fallback` until then and where nothing measures. */
function useMeasuredWidth(fit: boolean, fallback: number): [React.RefObject<SVGSVGElement | null>, number] {
  const ref = useRef<SVGSVGElement>(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const element = ref.current;
    if (!fit || !element || typeof ResizeObserver === 'undefined') {
      return undefined;
    }
    const observer = new ResizeObserver(([entry]) => {
      const measured = Math.round(entry.contentRect.width);
      if (measured > 0) {
        setWidth(measured);
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [fit]);
  return [ref, width];
}

/** Where a mark's label is anchored: centred on its line, or kept inside the drawing when the line is near an edge. */
function markAnchor(at: number, label: string, width: number): 'start' | 'middle' | 'end' {
  const half = (label.length * CHAR_WIDTH) / 2;
  if (at - half < 0) return 'start';
  return at + half > width ? 'end' : 'middle';
}

/** The x labels that fit side by side: every n-th one, counted back from the last, when they would touch. */
function fittingLabels(
  labels: { x: number; label: string }[],
  x: (value: number) => number,
): { x: number; label: string }[] {
  if (labels.length < 2) return labels;
  const widest = Math.max(...labels.map((item) => item.label.length)) * CHAR_WIDTH + LABEL_GAP;
  const apart = Math.min(...labels.slice(1).map((item, index) => Math.abs(x(item.x) - x(labels[index].x))));
  const every = Math.max(1, Math.ceil(widest / apart));
  return labels.filter((_, index) => (labels.length - 1 - index) % every === 0);
}

/** The marks of a chart: a dashed vertical line over the plot with its label at the top. */
function DrawnMarks({
  marks,
  x,
  top,
  plotHeight,
  width,
}: {
  marks: ChartMark[];
  x: (value: number) => number;
  top: number;
  plotHeight: number;
  width: number;
}): React.ReactElement {
  return (
    <>
      {marks.map((mark) => (
        <g key={`${mark.x}-${mark.label}`} data-mark={mark.label}>
          <line
            x1={x(mark.x)}
            x2={x(mark.x)}
            y1={top}
            y2={top + plotHeight}
            stroke={mark.color ?? AXIS_COLOR}
            strokeDasharray={DASH}
          />
          <text
            x={x(mark.x)}
            y={top - 6}
            textAnchor={markAnchor(x(mark.x), mark.label, width)}
            fill={mark.color ?? AXIS_COLOR}
            fontSize="11"
          >
            {mark.label}
          </text>
        </g>
      ))}
    </>
  );
}

/** The grid rows of a chart with the values of each y axis beside them and the axis titles above. */
function DrawnAxes({
  edge,
  plotHeight,
  width,
  grid,
  left,
  right,
}: {
  edge: { left: number; right: number; top: number };
  plotHeight: number;
  width: number;
  grid: string;
  left: { label: ChartLabel; max: number };
  right: { label: ChartLabel; max: number } | null;
}): React.ReactElement {
  return (
    <>
      {[0, 0.5, 1].map((row) => {
        const rowY = edge.top + row * plotHeight;
        return (
          <g key={row}>
            <line x1={edge.left} x2={width - edge.right} y1={rowY} y2={rowY} stroke={grid} />
            <text x={edge.left - 8} y={rowY} textAnchor="end" dominantBaseline="middle" fill={AXIS_COLOR} fontSize="11">
              {axisValue((1 - row) * left.max, left.label)}
            </text>
            {right ? (
              <text
                x={width - edge.right + 8}
                y={rowY}
                textAnchor="start"
                dominantBaseline="middle"
                fill={AXIS_COLOR}
                fontSize="11"
              >
                {axisValue((1 - row) * right.max, right.label)}
              </text>
            ) : null}
          </g>
        );
      })}
      {left.label.title ? (
        <text x={edge.left - 8} y={edge.top - 12} textAnchor="end" fill={AXIS_COLOR} fontSize="10">
          {left.label.title}
        </text>
      ) : null}
      {right?.label.title ? (
        <text x={width - edge.right + 8} y={edge.top - 12} textAnchor="start" fill={AXIS_COLOR} fontSize="10">
          {right.label.title}
        </text>
      ) : null}
    </>
  );
}

/** A line chart: lines scaled to a left axis and, when a line asks for it, a right axis, with optional x labels and marks. */
export function SeriesChart({
  lines,
  left,
  right,
  xLabels = [],
  marks = [],
  height = 180,
  fit = false,
  xPadding = 0,
  ariaLabel,
}: {
  lines: ChartLine[];
  left: ChartLabel;
  right?: ChartLabel;
  xLabels?: { x: number; label: string }[];
  marks?: ChartMark[];
  /** The height of the drawing in pixels. */
  height?: number;
  /** Draw at the width of the card at one to one, so text keeps its size, instead of scaling a 640-wide drawing. */
  fit?: boolean;
  /** Room kept inside the plot before the first x and after the last, in the unit of x; none when not given. */
  xPadding?: number;
  ariaLabel?: string;
}): React.ReactElement {
  const theme = useTheme();
  const [ref, measured] = useMeasuredWidth(fit, WIDTH);
  const viewWidth = fit ? measured : WIDTH;
  const viewHeight = fit ? height : VIEW_HEIGHT;
  const grid = theme.vars?.palette.divider ?? theme.palette.divider;
  const leftLines = lines.filter((line) => line.axis !== 'right');
  const rightLines = right ? lines.filter((line) => line.axis === 'right') : [];
  const rightAxis = right && rightLines.length > 0 ? right : null;
  const edge = {
    left: 44,
    right: rightAxis ? 78 : xLabels.length > 0 ? LABEL_EDGE : 12,
    top: marks.length > 0 ? 24 : 12,
  };
  const bottom = xLabels.length > 0 ? 28 : 12;
  const plotWidth = viewWidth - edge.left - edge.right;
  const plotHeight = viewHeight - edge.top - bottom;
  const xs = lines.flatMap((line) => line.points.map((point) => point.x));
  const first = Math.min(...xs) - xPadding;
  const span = Math.max(...xs) + xPadding - first;
  const x = (value: number): number => edge.left + (span > 0 ? ((value - first) * plotWidth) / span : 0);
  const maxLeft = axisMax(leftLines, left);
  const maxRight = rightAxis ? axisMax(rightLines, rightAxis) : 1;
  const scaled = (max: number) => (value: number) => edge.top + (1 - value / max) * plotHeight;
  const yLeft = scaled(maxLeft);
  const yRight = scaled(maxRight);
  return (
    <svg
      ref={ref}
      viewBox={`0 0 ${viewWidth} ${viewHeight}`}
      role="img"
      aria-label={ariaLabel}
      style={{ width: '100%', height }}
    >
      <DrawnAxes
        edge={edge}
        plotHeight={plotHeight}
        width={viewWidth}
        grid={grid}
        left={{ label: left, max: maxLeft }}
        right={rightAxis ? { label: rightAxis, max: maxRight } : null}
      />
      {fittingLabels(xLabels, x).map((item) => (
        <text
          key={item.x}
          x={x(item.x)}
          y={edge.top + plotHeight + 16}
          textAnchor="middle"
          fill={AXIS_COLOR}
          fontSize="11"
        >
          {item.label}
        </text>
      ))}
      <DrawnMarks marks={marks} x={x} top={edge.top} plotHeight={plotHeight} width={viewWidth} />
      {lines.map((line) => (
        <DrawnLine key={line.key} line={line} x={x} y={line.axis === 'right' && rightAxis ? yRight : yLeft} />
      ))}
    </svg>
  );
}
