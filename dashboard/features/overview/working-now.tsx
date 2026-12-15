import type { ReactElement } from 'react';
import type { OverviewWorking } from '@contract/api';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { money } from '../../lib/format/format';
import { stepLabel } from '../run';
import { figureSx } from './figure-style';
import { Segments, type Segment } from '../../components/ui/progress/segments';

interface Bar {
  segments: Segment[];
  words: string;
}

function stepBar({ names, current }: NonNullable<OverviewWorking['steps']>): Bar {
  const now = names[current] === undefined ? 'no step' : stepLabel(names[current]);
  const done = Math.min(current, names.length);
  return {
    words: `now ${now}`,
    segments: [
      { key: 'done', value: done, color: 'success.main', label: 'steps done' },
      {
        key: 'current',
        value: names[current] === undefined ? 0 : 1,
        color: 'var(--chart-active)',
        label: now,
        text: `now ${now}`,
      },
      { key: 'left', value: Math.max(names.length - done - 1, 0), color: 'action.disabled', label: 'steps left' },
    ],
  };
}

function subtaskBar({ merged, running, waiting }: NonNullable<OverviewWorking['subtasks']>): Bar {
  return {
    words: `${merged} merged, ${running} running`,
    segments: [
      { key: 'merged', value: merged, color: 'success.main', label: 'merged' },
      { key: 'running', value: running, color: 'var(--chart-active)', label: 'running' },
      { key: 'waiting', value: waiting, color: 'action.disabled', label: 'waiting' },
    ],
  };
}

function barOf(run: OverviewWorking): Bar | null {
  if (run.steps) return stepBar(run.steps);
  return run.subtasks ? subtaskBar(run.subtasks) : null;
}

function Card({ run }: { run: OverviewWorking }): ReactElement {
  const bar = barOf(run);
  return (
    <Box
      component="li"
      sx={{ flex: '1 1 240px', minWidth: 0, p: 1.5, border: 1, borderColor: 'divider', borderRadius: 1 }}
    >
      <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 1 }}>
        <Typography sx={{ overflowWrap: 'anywhere', minWidth: 0 }}>{run.title}</Typography>
        <Typography sx={{ ...figureSx, color: 'var(--chart-money)' }}>{money(run.usd)}</Typography>
      </Box>
      {bar ? <Segments shape="bar" label={run.title} segments={bar.segments} /> : null}
      {bar ? (
        <Typography variant="body2" color="text.secondary">
          {bar.words}
        </Typography>
      ) : null}
      {run.sentBack > 0 ? (
        <Typography variant="body2" color="text.secondary">
          {`sent back ${run.sentBack} ${run.sentBack === 1 ? 'time' : 'times'}`}
        </Typography>
      ) : null}
    </Box>
  );
}

/** Up to two running tasks, each with its step or subtask bar. */
export function WorkingNow({ runs }: { runs: OverviewWorking[] }): ReactElement {
  if (runs.length === 0) return <Typography color="text.secondary">Nothing is running now</Typography>;
  return (
    <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexWrap: 'wrap', gap: 1 }}>
      {runs.slice(0, 2).map((run) => (
        <Card key={run.key} run={run} />
      ))}
    </Box>
  );
}
