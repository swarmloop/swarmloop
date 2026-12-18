import type { ReactElement } from 'react';
import type { OverviewWorking } from '@contract/api';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { money, plural } from '../../lib/format/format';
import { phaseOf } from '../run';
import { cardSx } from './card-style';
import { figureSx } from './figure-style';
import { Segments } from '../../components/ui/progress/segments';
import { StepBar } from '../../components/ui/progress/step-bar';

function SentBackWords({ count }: { count: number }): ReactElement {
  return (
    <>
      {'sent back '}
      <Box component="strong" sx={{ fontWeight: 500, color: 'text.primary' }}>
        {count}
      </Box>
      {` ${plural(count, 'time', 'times')}`}
    </>
  );
}

function EpicBar({
  title,
  subtasks,
  sentBack,
}: {
  title: string;
  subtasks: NonNullable<OverviewWorking['subtasks']>;
  sentBack: number;
}) {
  const { merged, running, waiting, total } = subtasks;
  return (
    <>
      <Segments
        shape="bar"
        label={title}
        segments={[
          { key: 'merged', value: merged, color: 'var(--chart-done)', label: 'merged' },
          { key: 'running', value: running, color: 'var(--chart-active)', label: 'running' },
          { key: 'waiting', value: waiting, color: 'divider', label: 'waiting' },
        ]}
      />
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1, fontSize: '0.8125rem' }}>
        {`epic of ${total} ${plural(total, 'subtask', 'subtasks')} · ${merged} merged, ${running} running`}
        {sentBack > 0 ? (
          <>
            {' · '}
            <SentBackWords count={sentBack} />
          </>
        ) : null}
      </Typography>
    </>
  );
}

function TaskBar({ run, steps }: { run: OverviewWorking; steps: NonNullable<OverviewWorking['steps']> }) {
  const step = steps.names[steps.current];
  if (step === undefined) {
    return run.sentBack > 0 ? (
      <Typography variant="caption" color="text.secondary">
        <SentBackWords count={run.sentBack} />
      </Typography>
    ) : null;
  }
  return <StepBar phase={phaseOf(step)}>{run.sentBack > 0 ? <SentBackWords count={run.sentBack} /> : null}</StepBar>;
}

function Card({ run }: { run: OverviewWorking }): ReactElement {
  return (
    <Box component="li" sx={cardSx}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 1, mb: 1 }}>
        <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere', minWidth: 0 }}>
          {run.title}
        </Typography>
        <Typography variant="body2" sx={{ ...figureSx, color: 'secondary.main' }}>
          {money(run.usd)}
        </Typography>
      </Box>
      {run.steps ? <TaskBar run={run} steps={run.steps} /> : null}
      {run.subtasks ? <EpicBar title={run.title} subtasks={run.subtasks} sentBack={run.sentBack} /> : null}
    </Box>
  );
}

/** Up to two running tasks, each with its step or subtask bar. */
export function WorkingNow({ runs }: { runs: OverviewWorking[] }): ReactElement {
  if (runs.length === 0) return <Typography color="text.secondary">Nothing is running now</Typography>;
  return (
    <Box
      component="ul"
      sx={{
        listStyle: 'none',
        m: 0,
        p: 0,
        display: 'grid',
        gridTemplateColumns: 'minmax(0, 1fr)',
        gap: 2.5,
        '@container (min-width: 900px)': { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
      }}
    >
      {runs.slice(0, 2).map((run) => (
        <Card key={run.key} run={run} />
      ))}
    </Box>
  );
}
