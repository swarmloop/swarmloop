import type { MilestoneStatus } from '../../../contract/backlog/backlog';
import type { FigureReads, QuarterRow, RunFiguresRow } from '../../../history/kept-figures/figure-reads';
import { PLANNER_STEP } from '../../../history/kept-figures/figure-writes';
import { inMilestone, type StatsTaskRow } from '../../../history/stats/milestone-tasks';
import { milestoneCost, type MilestoneCost } from '../../../pipeline/backlog/milestone-cost';
import { localDay } from '../../done-lately/local-day';

/**
 * What a milestone's cost is read for: the range's start (null for all time), the last local day, the viewer's offset,
 * the task rows and the range's runs, as the figures hold them. A range the figures read by day also brings its quarter
 * rows, so they are not read again; a range read by hour leaves them out.
 */
export interface CostRange {
  since: string | null;
  to: string;
  tzOffset: number;
  tasks: StatsTaskRow[];
  runs: readonly RunFiguresRow[];
  quarters?: readonly QuarterRow[];
}

/**
 * The tasks' spend of each milestone over the range, from the runs' own kept figures: a run created or done in the
 * range counts its own spend, and a top-level run done in the range its subtasks' too, so a subtask of such a run is not
 * counted twice. A subtask goes to the milestone of its top-level run.
 */
function taskSpendOf(runs: readonly RunFiguresRow[], since: string, tasks: StatsTaskRow[]): Map<number, number> {
  const taskById = new Map(tasks.filter(inMilestone).map((task) => [task.id, task]));
  const spend = new Map<number, number>();
  const add = (milestoneId: number, usd: number): void =>
    void spend.set(milestoneId, (spend.get(milestoneId) ?? 0) + usd);
  for (const run of runs) {
    const top = taskById.get(run.parentRunId ?? run.id);
    if (!top) continue;
    const topDone = top.doneAt !== null && top.doneAt >= since;
    if (run.parentRunId === null) add(top.milestoneId, run.spentUsd + (topDone ? run.subtasksUsd : 0));
    else if (!topDone) add(top.milestoneId, run.spentUsd);
  }
  return spend;
}

/**
 * The cost of each milestone over a range, from kept figures only. All time is `kept`, the milestones' kept totals. A range
 * takes the tasks' cost from the runs of the range and the planner's from the milestone's planner quarter rows of the
 * range; an active milestone's planner turns count whatever their time, as its kept planner total.
 */
export async function costsInRange(
  reads: FigureReads,
  { since, to, tzOffset, tasks, runs, quarters: held }: CostRange,
  milestones: readonly { id: number; status: MilestoneStatus }[],
  kept: ReadonlyMap<number, MilestoneCost>,
): Promise<ReadonlyMap<number, MilestoneCost>> {
  if (since === null) return kept;
  const quarters = held ?? (await reads.quarters({ from: localDay(since, tzOffset), to, tzOffset, unit: 'day' }));
  const taskSpend = taskSpendOf(runs, since, tasks);
  const planned = new Map<number, number>();
  for (const { step, milestoneId, usd } of quarters) {
    if (step === PLANNER_STEP && milestoneId !== null) planned.set(milestoneId, (planned.get(milestoneId) ?? 0) + usd);
  }
  return new Map(
    milestones.map(({ id, status }): [number, MilestoneCost] => [
      id,
      milestoneCost({
        taskUsd: taskSpend.get(id) ?? 0,
        plannerUsd: status === 'active' ? (kept.get(id)?.plannerUsd ?? 0) : (planned.get(id) ?? 0),
      }),
    ]),
  );
}
