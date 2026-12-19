import type { ReactElement } from 'react';
import type { OverviewWorking } from '@contract/api';
import { taskStateWord } from '@contract/states/state-words';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { CardLabel } from '../../components/ui/cards/card-label';
import { FigureCard } from '../../components/ui/cards/figure-card';
import { Segments } from '../../components/ui/progress/segments';
import { StepBar } from '../../components/ui/progress/step-bar';
import { TaskRow } from '../../components/ui/rows/task-row';
import { RunStateIcon } from '../../components/ui/status/state-icon';
import { hoursMinutes, localTime, money, plural } from '../../lib/format/format';
import { EpicSubtasks } from '../backlogs';
import { phaseOf } from '../run';
import { SeeAllLink } from './links';

/** A running task of the Overview; an epic with its slug and backlog name can be unfolded into its subtasks. */
type WorkingRun = OverviewWorking & { backlog?: string };

interface WorkingNowProps {
  runs: WorkingRun[];
  /** How many tasks are running in all; the number of runs given when left out. */
  count?: number;
  /** The time the elapsed times count to, in ms; the present when left out. */
  now?: number;
}

const RUNNING = taskStateWord({ status: 'running', run: { state: 'working' } }, localTime);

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

/** The words after an epic's title: its subtask counts and how often it was sent back. */
function epicCaption({ subtasks, sentBack }: OverviewWorking): ReactElement | undefined {
  if (subtasks === null) {
    return undefined;
  }
  const { merged, total } = subtasks;
  return (
    <>
      {`${total} ${plural(total, 'subtask', 'subtasks')} · ${merged} merged`}
      {sentBack > 0 ? (
        <>
          {' · '}
          <SentBackWords count={sentBack} />
        </>
      ) : null}
    </>
  );
}

/** The bar under a title: the subtask bar of an epic, or the step bar of a task with the sent-back words. */
function barOf(run: OverviewWorking): ReactElement | undefined {
  if (run.subtasks) {
    const { merged, running, waiting } = run.subtasks;
    return (
      <Segments
        shape="bar"
        label={run.title}
        segments={[
          { key: 'merged', value: merged, color: 'var(--chart-done)', label: 'merged' },
          { key: 'running', value: running, color: 'var(--chart-active)', label: 'running' },
          { key: 'waiting', value: waiting, color: 'divider', label: 'waiting' },
        ]}
      />
    );
  }
  const step = run.steps?.names[run.steps.current];
  if (step === undefined) {
    return run.sentBack > 0 ? (
      <Typography variant="caption" color="text.secondary">
        <SentBackWords count={run.sentBack} />
      </Typography>
    ) : undefined;
  }
  return <StepBar phase={phaseOf(step)}>{run.sentBack > 0 ? <SentBackWords count={run.sentBack} /> : null}</StepBar>;
}

function WorkingRow({ run, now }: { run: WorkingRun; now: number }): ReactElement {
  const lines =
    run.subtasks !== null && run.slug !== null && run.backlog !== undefined ? (
      <EpicSubtasks name={run.backlog} slug={run.slug} />
    ) : undefined;
  return (
    <Box component="li" sx={{ listStyle: 'none', borderTop: 1, borderColor: 'divider', minWidth: 0 }}>
      <TaskRow
        title={run.title}
        href={`/runs/${run.key}`}
        slug={run.slug ?? undefined}
        time={hoursMinutes(Math.max(0, now - Date.parse(run.startedAt)))}
        icon={<RunStateIcon view={RUNNING} size={20} />}
        money={money(run.usd)}
        caption={epicCaption(run)}
        bar={barOf(run)}
        toggle={lines !== undefined}
        running
      >
        {lines}
      </TaskRow>
    </Box>
  );
}

/** Every running task as one card of rows, each with its money and its step or subtask bar. */
export function WorkingNow({ runs, count = runs.length, now = Date.now() }: WorkingNowProps): ReactElement {
  return (
    <FigureCard component="section" aria-label="Working now" flush>
      <Box sx={{ px: 2, py: 1.5 }}>
        <CardLabel component="h2" aside={<SeeAllLink />}>
          {'Working now '}
          <Box
            component="span"
            sx={{
              ml: 1,
              fontFamily: 'var(--font-mono)',
              fontSize: '0.875rem',
              color: 'text.primary',
              letterSpacing: 0,
            }}
          >
            {count}
          </Box>
        </CardLabel>
      </Box>
      {runs.length === 0 ? (
        <Typography color="text.secondary" sx={{ px: 2, pb: 2 }}>
          Nothing is running now
        </Typography>
      ) : (
        <Box component="ul" sx={{ m: 0, p: 0 }}>
          {runs.map((run) => (
            <WorkingRow key={run.key} run={run} now={now} />
          ))}
        </Box>
      )}
    </FigureCard>
  );
}
