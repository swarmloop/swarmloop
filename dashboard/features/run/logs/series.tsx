'use client';

import Typography from '@mui/material/Typography';
import type { SxProps, Theme } from '@mui/material/styles';
import { SeriesChart, SeriesLegend, type ChartLine } from '../../../components/ui/series-chart';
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

const COLORS = ['#2f5d73', '#8a5a2a', '#5a7a3a', '#6a6a3a', '#3a6a7a', '#7a5a3a'];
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

/** The legend value of a line's last sample: CPU in cores, then memory. */
function legendValue(sample: Point): string {
  return `${cores(sample.cpu)} cores · ${memory(sample.memory)}`;
}

/** The CPU line (left axis) and the memory line (right axis, dashed) of one run of samples. */
function pair(
  key: string,
  label: string,
  samples: Point[],
  at: (sample: Point, index: number) => number,
  color: { cpu: string; memory: string },
  memoryWidth: number,
): ChartLine[] {
  return [
    {
      key: `${key}-cpu`,
      label: `${label} CPU`,
      unit: 'cores',
      color: color.cpu,
      points: samples.map((sample, index) => ({ x: at(sample, index), y: sample.cpu })),
    },
    {
      key: `${key}-memory`,
      label: `${label} memory`,
      unit: 'bytes',
      color: color.memory,
      dashed: true,
      axis: 'right',
      width: memoryWidth,
      points: samples.map((sample, index) => ({ x: at(sample, index), y: sample.memory })),
    },
  ];
}

/** The chart lines of resource samples: with `lines` each source is a pair on the time axis, else one pair by sample. */
export function resourceLines(samples: Point[], lines?: SeriesLine[]): ChartLine[] {
  if (!lines) {
    return pair('samples', '', samples, (_sample, index) => index, { cpu: CORES_COLOR, memory: MEMORY_COLOR }, 2);
  }
  return lines.flatMap((line, index) =>
    pair(
      line.label,
      line.label,
      line.samples,
      (sample) => Date.parse(sample.at ?? ''),
      { cpu: lineColor(index, lines.length), memory: memoryColor(index, lines.length) },
      1.5,
    ),
  );
}

/** The legend of a chart: one entry per source when it has several, else the cores and memory pair (solid and dashed). */
export function ResourceLegend({
  samples,
  lines,
  sx,
}: {
  samples: Point[];
  lines?: SeriesLine[];
  sx?: SxProps<Theme>;
}): React.ReactElement {
  if (lines && lines.length > 1) {
    const entries = lines.map((line, index) => {
      const last = line.samples.at(-1);
      return {
        key: line.label,
        label: last ? `${line.label} ${legendValue(last)}` : line.label,
        unit: 'cores',
        color: lineColor(index, lines.length),
        points: [],
      };
    });
    return <SeriesLegend lines={entries} sx={sx} />;
  }
  const last = samples.at(-1);
  const entries: ChartLine[] = [
    {
      key: 'cpu',
      label: lines ? 'cores' : `CPU${last ? ` ${cores(last.cpu)} cores` : ''}`,
      unit: 'cores',
      color: CORES_COLOR,
      points: [],
    },
    {
      key: 'memory',
      label: lines ? 'memory' : `memory${last ? ` ${memory(last.memory)}` : ''}`,
      unit: 'bytes',
      color: MEMORY_COLOR,
      dashed: true,
      points: [],
    },
  ];
  return <SeriesLegend lines={entries} sx={sx} />;
}

/** CPU and memory over time: CPU in cores on the left axis, scaled to the peak, memory on the right (dashed). With `lines` each line has its own colour and the x axis is time; else one line by sample. */
export function ResourceChart({
  samples,
  lines,
  filesRemoved = false,
  legend = true,
}: {
  samples: Point[];
  lines?: SeriesLine[];
  /** Draw the legend above the plot; a card that places `ResourceLegend` itself leaves it out. */
  legend?: boolean;
  /** The run's old files were removed: a chart with no samples says so. */
  filesRemoved?: boolean;
}): React.ReactElement {
  const none = (lines ?? [{ samples }]).every((line) => line.samples.length === 0);
  if (filesRemoved && none) {
    return <SamplesRemoved />;
  }
  return (
    <div>
      {legend ? <ResourceLegend samples={samples} lines={lines} sx={{ mb: 0.75 }} /> : null}
      <SeriesChart
        lines={resourceLines(samples, lines)}
        left={{ format: cores, floor: 100 }}
        right={{ format: memory, floor: 1 }}
        ariaLabel="CPU and memory"
      />
    </div>
  );
}
