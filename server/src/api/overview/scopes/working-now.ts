import type { OverviewWorking, RunSummary } from '../../../contract/api';
import { STEPS } from '../../../contract/steps/steps';
import { byNewest, isRunningTopLevel } from '../progress/running-now';

/** How many running runs the Overview shows. */
const SHOWN = 2;

type TaskCounts = NonNullable<RunSummary['taskCounts']>;

/** An epic's subtasks by state, skipped ones left out as everywhere on the Overview. */
function subtasksOf(counts: TaskCounts): NonNullable<OverviewWorking['subtasks']> {
  const merged = counts.merged ?? 0;
  const running = (counts.running ?? 0) + (counts.green ?? 0);
  const total = Object.entries(counts).reduce((sum, [status, count]) => (status === 'skipped' ? sum : sum + count), 0);
  return { merged, running, waiting: total - merged - running, total };
}

function workingOf(row: RunSummary, sentBack: number): OverviewWorking {
  return {
    key: row.key,
    title: row.title,
    usd: row.epic?.usd ?? row.usd,
    sentBack,
    steps: row.taskCounts ? null : { names: [...STEPS], current: STEPS.findIndex((name) => name === row.currentStep) },
    subtasks: row.taskCounts ? subtasksOf(row.taskCounts) : null,
  };
}

/** The running top-level runs of a scope, newest first: at most two, and how many more there are. */
export function workingNowOf(
  runs: RunSummary[],
  sentBackOf: (runKey: string) => number,
): { runs: OverviewWorking[]; more: number } {
  const running = runs.filter(isRunningTopLevel).sort(byNewest);
  return {
    runs: running.slice(0, SHOWN).map((row) => workingOf(row, sentBackOf(row.key))),
    more: Math.max(0, running.length - SHOWN),
  };
}
