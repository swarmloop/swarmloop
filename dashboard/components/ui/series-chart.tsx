'use client';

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

/** A dashed vertical line at `x` with its label at the top. */
interface ChartMark {
  x: number;
  label: string;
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

/** A line chart: lines scaled to a left axis and, when a line asks for it, a right axis, with optional x labels and marks. */
export function SeriesChart({
  lines,
  left,
  right,
  xLabels = [],
  marks = [],
  height = 180,
  ariaLabel,
}: {
  lines: ChartLine[];
  left: ChartLabel;
  right?: ChartLabel;
  xLabels?: { x: number; label: string }[];
  marks?: ChartMark[];
  /** The height of the drawing in pixels. */
  height?: number;
  ariaLabel?: string;
}): React.ReactElement {
  const theme = useTheme();
  const grid = theme.vars?.palette.divider ?? theme.palette.divider;
  const leftLines = lines.filter((line) => line.axis !== 'right');
  const rightLines = right ? lines.filter((line) => line.axis === 'right') : [];
  const rightAxis = right && rightLines.length > 0 ? right : null;
  const edge = { left: 44, right: rightAxis ? 78 : 12, top: marks.length > 0 ? 24 : 12 };
  const bottom = xLabels.length > 0 ? 28 : 12;
  const plotWidth = WIDTH - edge.left - edge.right;
  const plotHeight = VIEW_HEIGHT - edge.top - bottom;
  const xs = lines.flatMap((line) => line.points.map((point) => point.x));
  const first = Math.min(...xs);
  const span = Math.max(...xs) - first;
  const x = (value: number): number => edge.left + (span > 0 ? ((value - first) * plotWidth) / span : 0);
  const maxLeft = axisMax(leftLines, left);
  const maxRight = rightAxis ? axisMax(rightLines, rightAxis) : 1;
  const scaled = (max: number) => (value: number) => edge.top + (1 - value / max) * plotHeight;
  const yLeft = scaled(maxLeft);
  const yRight = scaled(maxRight);
  return (
    <svg viewBox={`0 0 ${WIDTH} ${VIEW_HEIGHT}`} role="img" aria-label={ariaLabel} style={{ width: '100%', height }}>
      {[0, 0.5, 1].map((row) => {
        const rowY = edge.top + row * plotHeight;
        return (
          <g key={row}>
            <line x1={edge.left} x2={WIDTH - edge.right} y1={rowY} y2={rowY} stroke={grid} />
            <text x={edge.left - 8} y={rowY} textAnchor="end" dominantBaseline="middle" fill={AXIS_COLOR} fontSize="11">
              {axisValue((1 - row) * maxLeft, left)}
            </text>
            {rightAxis ? (
              <text
                x={WIDTH - edge.right + 8}
                y={rowY}
                textAnchor="start"
                dominantBaseline="middle"
                fill={AXIS_COLOR}
                fontSize="11"
              >
                {axisValue((1 - row) * maxRight, rightAxis)}
              </text>
            ) : null}
          </g>
        );
      })}
      {left.title ? (
        <text x={edge.left - 8} y={edge.top - 12} textAnchor="end" fill={AXIS_COLOR} fontSize="10">
          {left.title}
        </text>
      ) : null}
      {rightAxis?.title ? (
        <text x={WIDTH - edge.right + 8} y={edge.top - 12} textAnchor="start" fill={AXIS_COLOR} fontSize="10">
          {rightAxis.title}
        </text>
      ) : null}
      {xLabels.map((item) => (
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
      {marks.map((mark) => (
        <g key={`${mark.x}-${mark.label}`} data-mark={mark.label}>
          <line
            x1={x(mark.x)}
            x2={x(mark.x)}
            y1={edge.top}
            y2={edge.top + plotHeight}
            stroke={AXIS_COLOR}
            strokeDasharray={DASH}
          />
          <text x={x(mark.x)} y={edge.top - 6} textAnchor="middle" fill={AXIS_COLOR} fontSize="11">
            {mark.label}
          </text>
        </g>
      ))}
      {lines.map((line) => (
        <DrawnLine key={line.key} line={line} x={x} y={line.axis === 'right' && rightAxis ? yRight : yLeft} />
      ))}
    </svg>
  );
}
