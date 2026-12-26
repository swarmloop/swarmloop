import type { ReactElement } from 'react';
import { useState } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Typography from '@mui/material/Typography';
import { DisclosureIcon } from '../../../../components/ui/disclosure-icon';
import { ResourceChart, ResourceLegend, SamplesRemoved, type SeriesLine } from '../../logs/series';
import { cores, memory } from '../../../../lib/format/format';
import type { CheckCommandView, StepView } from '@contract/api';
import { NO_SAMPLES_AFTER_RESTART } from '@contract/states/restart-wait';

type Sample = StepView['visits'][number]['samples'][number];

/** The name a source has in the legend: `agent`, `setup`, or `command <index>`. */
function sourceLabel(source: string): string {
  return /^\d+$/.test(source) ? `command ${source}` : source;
}

/** The step total at each sample time: every source counts with the last value it had. */
function totalLine(samples: Sample[]): SeriesLine {
  const latest = new Map<string, Sample>();
  const total: SeriesLine['samples'] = [];
  for (const sample of [...samples].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
    latest.set(sample.source, sample);
    const current = [...latest.values()];
    total.push({
      at: sample.at,
      cpu: current.reduce((sum, item) => sum + item.cpu, 0),
      memory: current.reduce((sum, item) => sum + item.memory, 0),
    });
  }
  return { label: 'total', samples: total };
}

/** One line per source and the step total, or the one source's own line when the step sampled one source. */
function sourceLines(samples: Sample[]): SeriesLine[] {
  const sources = [...new Set(samples.map((sample) => sample.source))];
  if (sources.length < 2) {
    return [{ label: sourceLabel(sources[0]), samples }];
  }
  return [
    ...sources.map((source) => ({
      label: sourceLabel(source),
      samples: samples.filter((item) => item.source === source),
    })),
    totalLine(samples),
  ];
}

function NoSamplesLine(): ReactElement {
  return (
    <Typography color="text.secondary" sx={{ mt: 2, fontSize: 13 }}>
      {NO_SAMPLES_AFTER_RESTART}
    </Typography>
  );
}

/** The sentence of a step that started no container. */
export const NO_CONTAINER = 'This step started no container.';

/** The sentence under the chart: what the agent took when the step sampled it, else how to read the two axes. */
function chartSentence(samples: Sample[]): string {
  const agent = samples.filter((sample) => sample.source === 'agent');
  if (agent.length === 0) {
    return 'CPU in cores on the left, memory on the right, dashed.';
  }
  const mean = (pick: (sample: Sample) => number): number =>
    agent.reduce((sum, item) => sum + pick(item), 0) / agent.length;
  return `The agent took ${cores(mean((item) => item.cpu))} cores and ${memory(mean((item) => item.memory))} on average; the rest is the commands it ran.`;
}

/** The `Resources` card of a visit: its title with the averages and peaks and the legend on one row, the CPU and memory chart and one sentence under it; a click on the title folds the chart, and its arrow shows on hover and focus. */
function Resources({
  visit,
  samples,
  lines,
}: {
  visit: StepView['visits'][number];
  samples: Sample[];
  lines: SeriesLine[];
}): ReactElement {
  const [open, setOpen] = useState(true);
  return (
    <Box
      component="section"
      aria-label="Resources"
      sx={{ mt: 2, p: 2, border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.paper' }}
    >
      <Box sx={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', columnGap: 2, rowGap: 0.5 }}>
        <ButtonBase
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          sx={{
            gap: 0.5,
            fontSize: 14,
            fontWeight: 600,
            '& svg': { opacity: 0 },
            '&:hover svg, &.Mui-focusVisible svg': { opacity: 1 },
          }}
        >
          Resources
          <DisclosureIcon open={open} />
        </ButtonBase>
        <Typography color="text.secondary" sx={{ fontSize: 13 }}>
          {`${cores(visit.cpuAvg)} cores avg · ${cores(visit.cpuPeak)} peak · ${memory(visit.memPeak)} peak`}
        </Typography>
        <ResourceLegend samples={[]} lines={lines} sx={{ ml: 'auto' }} />
      </Box>
      {open ? (
        <>
          <ResourceChart samples={[]} lines={lines} legend={false} />
          <Typography color="text.secondary" sx={{ mt: 1, fontSize: 13 }}>
            {chartSentence(samples)}
          </Typography>
        </>
      ) : null}
    </Box>
  );
}

/** The step ran, started no container and is not the restart case: it has nothing to draw. */
export function startedNoContainer(visit: StepView['visits'][number] | undefined, restarted: boolean): boolean {
  if (!visit) {
    return false;
  }
  const samples = visit.samples.filter((sample) => sample.source !== 'server');
  return samples.length === 0 && visit.killReason !== 'process died' && !restarted && visit.status !== 'running';
}

/** The resources of the containers the visit started. The server process itself is not a container. */
export function StepChart({
  visit,
  total = false,
  restarted = false,
  feed = false,
  filesRemoved = false,
}: {
  visit: StepView['visits'][number] | undefined;
  /** Draw the step total only, not a line for each source. */
  total?: boolean;
  /** The server restarted while the visit's agent kept running. */
  restarted?: boolean;
  /** The transcript is shown: it carries the no-container sentence in its top line. */
  feed?: boolean;
  /** The run's old files were removed, and the samples with them. */
  filesRemoved?: boolean;
}): ReactElement | null {
  if (!visit) {
    return null;
  }
  const samples = visit.samples.filter((sample) => sample.source !== 'server');
  if (samples.length === 0 && filesRemoved) {
    return <SamplesRemoved />;
  }
  if (samples.length === 0 && (visit.killReason === 'process died' || restarted)) {
    return <NoSamplesLine />;
  }
  if (startedNoContainer(visit, restarted)) {
    return feed ? null : (
      <Typography color="text.secondary" sx={{ mt: 2, fontSize: 13 }}>
        {NO_CONTAINER}
      </Typography>
    );
  }
  if (samples.length === 0) {
    return null;
  }
  return <Resources visit={visit} samples={samples} lines={total ? [totalLine(samples)] : sourceLines(samples)} />;
}

/** The chart of one check command: the samples of its container. */
export function CommandChart({
  visit,
  command,
}: {
  visit: StepView['visits'][number] | undefined;
  command: CheckCommandView;
}): ReactElement {
  const samples = (visit?.samples ?? []).filter((sample) => sample.source === String(command.index));
  if (samples.length === 0 && command.status === 'interrupted') {
    return <NoSamplesLine />;
  }
  return <ResourceChart samples={samples} />;
}
