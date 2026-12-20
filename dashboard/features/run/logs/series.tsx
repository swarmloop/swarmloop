'use client';

import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { useTheme, type SxProps, type Theme } from '@mui/material/styles';
import { cores, memory } from '../../../lib/format/format';

interface Point {
  at?: string;
  cpu: number;
  memory: number;
}

/** One line of the chart: a source of samples and its points in time order. */
export interface SeriesLine {
  label: string;
  samples: Point[];
}

/** What a chart with no samples says about a run whose old files were removed. */
const SAMPLES_REMOVED = "The CPU and memory samples were removed with the run's old files.";

/** The sentence that stands where the chart of a run with removed files would be. */
export function SamplesRemoved(): React.ReactElement {
  return (
    <Typography color="text.secondary" sx={{ mt: 2, fontSize: 13 }}>
      {SAMPLES_REMOVED}
    </Typography>
  );
}

/** The legend value of a line's last sample: CPU in cores, then memory. */
function legendValue(sample: Point): string {
  return `${cores(sample.cpu)} cores · ${memory(sample.memory)}`;
}

/** The grid lines and the value labels of the axes: CPU in cores on the left, memory on the right. */
function GridRows({
  maxCpu,
  maxMemory,
  frame,
}: {
  maxCpu: number;
  maxMemory: number;
  /** The plot area: its left and right edge, top and height. */
  frame: { left: number; right: number; top: number; height: number };
}): React.ReactElement {
  const theme = useTheme();
  const grid = theme.vars?.palette.divider ?? theme.palette.divider;
  return (
    <>
      {[0, 0.5, 1].map((row) => {
        const y = frame.top + row * frame.height;
        return (
          <g key={row}>
            <line x1={frame.left} x2={frame.right} y1={y} y2={y} stroke={grid} />
            <text x={frame.left - 8} y={y} textAnchor="end" dominantBaseline="middle" fill={AXIS_COLOR} fontSize="11">
              {axisValue((1 - row) * maxCpu, cores)}
            </text>
            <text
              x={frame.right + 8}
              y={y}
              textAnchor="start"
              dominantBaseline="middle"
              fill={AXIS_COLOR}
              fontSize="11"
            >
              {axisValue(maxMemory * (1 - row), memory)}
            </text>
          </g>
        );
      })}
    </>
  );
}

const COLORS = ['#2f5d73', '#8a5a2a', '#5a7a3a', '#6a6a3a', '#3a6a7a', '#7a5a3a'];

/** The two colours of a chart of one pair of lines: the cores in the active blue, the memory in the neutral axis grey. */
/** The value labels of both axes. */
const AXIS_COLOR = 'var(--chart-axis)';
const CORES_COLOR = 'var(--chart-active)';
const MEMORY_COLOR = 'var(--chart-axis)';

/** One line alone draws its cores in the cores colour; with several lines each source keeps one colour. */
function lineColor(index: number, lineCount: number): string {
  return lineCount <= 1 ? CORES_COLOR : COLORS[index % COLORS.length];
}

/** One line alone draws its memory in the memory colour; with several lines each source keeps one colour. */
function memoryColor(index: number, lineCount: number): string {
  return lineCount <= 1 ? MEMORY_COLOR : lineColor(index, lineCount);
}

/** An axis value, with the zero of an axis as a plain `0`. */
function axisValue(value: number, words: (value: number) => string): string {
  return value === 0 ? '0' : words(value);
}

/** The legend of a chart: one entry per source when it has several, else the cores and memory pair (solid and dashed). */
export function SeriesLegend({
  samples,
  lines,
  sx,
}: {
  samples: Point[];
  lines?: SeriesLine[];
  sx?: SxProps<Theme>;
}): React.ReactElement {
  const last = samples.at(-1);
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2, fontSize: 12, color: 'text.secondary', ...sx }}>
      {lines && lines.length > 1 ? (
        lines.map((line, index) => (
          <span key={line.label} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <i style={{ width: 18, height: 3, background: lineColor(index, lines.length), display: 'inline-block' }} />
            {line.label}
            {line.samples.length > 0 ? ` ${legendValue(line.samples[line.samples.length - 1])}` : ''}
          </span>
        ))
      ) : (
        <>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <i style={{ width: 18, height: 3, background: CORES_COLOR, display: 'inline-block' }} />
            {lines ? 'cores' : `CPU${last ? ` ${cores(last.cpu)} cores` : ''}`}
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <i style={{ width: 18, height: 0, borderTop: `3px dashed ${MEMORY_COLOR}`, display: 'inline-block' }} />
            {lines ? 'memory' : `memory${last ? ` ${memory(last.memory)}` : ''}`}
          </span>
        </>
      )}
    </Box>
  );
}

/** CPU and memory over time: CPU in cores on the left axis, scaled to the peak, memory on the right (dashed). With `lines` each line has its own colour and the x axis is time; else one line by sample. */
export function SeriesChart({
  samples,
  lines,
  filesRemoved = false,
  legend = true,
}: {
  samples: Point[];
  lines?: SeriesLine[];
  /** Draw the legend above the plot; a card that places `SeriesLegend` itself leaves it out. */
  legend?: boolean;
  /** The run's old files were removed: a chart with no samples says so. */
  filesRemoved?: boolean;
}): React.ReactElement {
  const none = (lines ?? [{ samples }]).every((line) => line.samples.length === 0);
  return filesRemoved && none ? <SamplesRemoved /> : <Chart samples={samples} lines={lines} legend={legend} />;
}

function Chart({
  samples,
  lines,
  legend,
}: {
  samples: Point[];
  lines?: SeriesLine[];
  legend: boolean;
}): React.ReactElement {
  const width = 640;
  const height = 160;
  const left = 44;
  const right = 78;
  const top = 12;
  const bottom = 12;
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  const drawn: SeriesLine[] = lines ?? [{ label: '', samples }];
  const everyPoint = drawn.flatMap((line) => line.samples);
  const maxMemory = Math.max(...everyPoint.map((sample) => sample.memory), 1);
  const times = lines ? everyPoint.map((sample) => Date.parse(sample.at ?? '')) : [];
  const first = Math.min(...times);
  const span = Math.max(...times) - first;
  const x = (index: number, count: number, sample: Point): number =>
    left +
    (lines && span > 0
      ? ((Date.parse(sample.at ?? '') - first) * plotWidth) / span
      : (index * plotWidth) / Math.max(count - 1, 1));
  const maxCpu = Math.max(...everyPoint.map((sample) => sample.cpu), 100);
  const yCpu = (value: number): number => top + (1 - Math.min(value, maxCpu) / maxCpu) * plotHeight;
  const yMem = (value: number): number => top + (1 - value / maxMemory) * plotHeight;
  const points = (line: SeriesLine, y: (value: number) => number, pick: (sample: Point) => number): string =>
    line.samples.map((sample, index) => `${x(index, line.samples.length, sample)},${y(pick(sample))}`).join(' ');
  const mark = samples.length === 1 ? samples[0] : null;
  return (
    <div>
      {legend ? <SeriesLegend samples={samples} lines={lines} sx={{ mb: 0.75 }} /> : null}
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="CPU and memory"
        style={{ width: '100%', height: 180 }}
      >
        <GridRows
          maxCpu={maxCpu}
          maxMemory={maxMemory}
          frame={{ left, right: width - right, top, height: plotHeight }}
        />
        {lines
          ? drawn.map((line, index) =>
              line.samples.length > 1 ? (
                <g key={line.label}>
                  <polyline
                    fill="none"
                    stroke={lineColor(index, drawn.length)}
                    strokeWidth="2"
                    points={points(line, yCpu, (item) => item.cpu)}
                  />
                  <polyline
                    fill="none"
                    stroke={memoryColor(index, drawn.length)}
                    strokeWidth="1.5"
                    strokeDasharray="7 4"
                    points={points(line, yMem, (item) => item.memory)}
                  />
                </g>
              ) : (
                line.samples.map((sample, point) => (
                  <g key={`${line.label}-${point}`}>
                    <circle cx={x(0, 1, sample)} cy={yCpu(sample.cpu)} r="4" fill={lineColor(index, drawn.length)} />
                    <circle
                      cx={x(0, 1, sample)}
                      cy={yMem(sample.memory)}
                      r="4"
                      fill={memoryColor(index, drawn.length)}
                    />
                  </g>
                ))
              ),
            )
          : null}
        {!lines && samples.length > 1 ? (
          <>
            <polyline
              fill="none"
              stroke={CORES_COLOR}
              strokeWidth="2"
              points={points(drawn[0], yCpu, (item) => item.cpu)}
            />
            <polyline
              fill="none"
              stroke={MEMORY_COLOR}
              strokeWidth="2"
              strokeDasharray="7 4"
              points={points(drawn[0], yMem, (item) => item.memory)}
            />
          </>
        ) : null}
        {!lines && mark ? (
          <>
            <circle cx={x(0, 1, mark)} cy={yCpu(mark.cpu)} r="4" fill={CORES_COLOR} />
            <circle cx={x(0, 1, mark)} cy={yMem(mark.memory)} r="4" fill={MEMORY_COLOR} />
          </>
        ) : null}
      </svg>
    </div>
  );
}
