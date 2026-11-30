import type { RunSummary } from '../../../contract/api';
import { isPlanned } from '../../../contract/states/planned';
import type { SubtaskStatus } from '../../../contract/states/run-state';
import type { OverviewMilestone } from '../../../contract/views/overview/progress';
import { milestoneCost } from '../../../pipeline/backlog/milestone-cost';

/** The active milestone of one backlog with its tasks, as the backlog's rows hold them. */
export interface ActiveMilestoneRows {
  backlog: string;
  milestone: { id: number; number: number; title: string };
  tasks: {
    key: string;
    slug: string;
    status: SubtaskStatus;
    depends: string[];
    position: number;
    runKey: string | null;
  }[];
}

/** How many tasks Up next names. */
const UP_NEXT = 3;

type Counts = Pick<OverviewMilestone, 'merged' | 'running' | 'waiting' | 'blocked' | 'total'>;

function countOf(tasks: ActiveMilestoneRows['tasks']): Counts {
  const counts: Counts = { merged: 0, running: 0, waiting: 0, blocked: 0, total: 0 };
  for (const { status } of tasks) {
    if (status === 'skipped') continue;
    counts.total += 1;
    if (status === 'merged') counts.merged += 1;
    else if (status === 'blocked') counts.blocked += 1;
    else if (status === 'running' || status === 'green') counts.running += 1;
    else counts.waiting += 1;
  }
  return counts;
}

function upNextOf(tasks: ActiveMilestoneRows['tasks'], runs: ReadonlyMap<string, RunSummary>): string[] {
  const merged = new Set(tasks.filter((task) => task.status === 'merged').map((task) => task.slug));
  return tasks
    .filter((task) => {
      const run = task.runKey ? runs.get(task.runKey) : undefined;
      return (
        run !== undefined && isPlanned(run.state, run.stateReason) && task.depends.every((slug) => merged.has(slug))
      );
    })
    .sort((a, b) => a.position - b.position)
    .slice(0, UP_NEXT)
    .map((task) => task.key);
}

/** The active milestone of each backlog: its counts, percent merged, cost and the tasks that start next. */
export function whereWeAre(
  milestones: ActiveMilestoneRows[],
  runs: ReadonlyMap<string, RunSummary>,
  turnUsd: ReadonlyMap<number, number>,
): OverviewMilestone[] {
  return milestones.map(({ backlog, milestone, tasks }) => {
    const counts = countOf(tasks);
    const costed = tasks.map((task) => {
      const run = task.runKey ? runs.get(task.runKey) : undefined;
      return { milestoneId: milestone.id, usd: run?.epic?.usd ?? run?.usd ?? 0 };
    });
    return {
      backlog,
      number: milestone.number,
      title: milestone.title,
      ...counts,
      percent: counts.total === 0 ? 0 : Math.round((counts.merged / counts.total) * 100),
      cost: milestoneCost(milestone.id, costed, turnUsd),
      upNext: upNextOf(tasks, runs),
    };
  });
}
