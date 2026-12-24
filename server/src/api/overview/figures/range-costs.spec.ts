import type { FigureReads } from '../../../history/kept-figures/figure-reads';
import type { StatsTaskRow } from '../../../history/stats/milestone-tasks';
import { taskRow } from '../milestones/task-rows.spec-helpers';
import { costsInRange } from './range-costs';

const SINCE = '2026-11-24T00:00:00.000Z';
const KEPT = new Map([
  [1, { usd: 5, tasksUsd: 4, plannerUsd: 1 }],
  [2, { usd: 9, tasksUsd: 7, plannerUsd: 2 }],
]);

const run = (id: number, parentRunId: number | null, spentUsd: number, subtasksUsd = 0) => ({
  id,
  key: `run-${id}`,
  parentRunId,
  spentUsd,
  subtasksUsd,
});
const task = (id: number, milestoneId: number, doneAt: string | null): StatsTaskRow =>
  taskRow(id, 'running', { milestoneId, doneAt });

/** A FigureReads that answers the runs and the planner quarter rows it is given, and notes the quarter range it is asked. */
function readsOf(runs: ReturnType<typeof run>[], planner: { milestoneId: number | null; usd: number }[] = []) {
  const asked: unknown[] = [];
  const reads = {
    runRows: () => Promise.resolve(runs),
    quarters: (range: unknown) => {
      asked.push(range);
      return Promise.resolve([
        ...planner.map((row) => ({ ...row, step: 'Backlog planner' })),
        { milestoneId: 2, usd: 40, step: 'implement' },
      ]);
    },
  } as unknown as FigureReads;
  return { reads, asked };
}

const MILESTONES = [
  { id: 1, status: 'accepted' as const },
  { id: 2, status: 'active' as const },
];
const range = (tasks: StatsTaskRow[]) => ({ since: SINCE, to: '2026-11-30', tzOffset: 0, tasks });

describe('costsInRange', () => {
  it('gives the kept totals for all time and reads nothing', async () => {
    const { reads, asked } = readsOf([]);

    const costs = await costsInRange(reads, { ...range([]), since: null }, MILESTONES, KEPT);

    expect(costs).toBe(KEPT);
    expect(asked).toEqual([]);
  });

  it("takes a milestone's tasks from the runs of the range and the planner of an accepted milestone from its quarter rows", async () => {
    const tasks = [task(1, 1, null), task(2, 2, null)];
    const { reads, asked } = readsOf([run(1, null, 0.5), run(2, null, 1.25)], [{ milestoneId: 1, usd: 0.75 }]);

    const costs = await costsInRange(reads, range(tasks), MILESTONES, KEPT);

    expect(costs.get(1)).toEqual({ usd: 1.25, tasksUsd: 0.5, plannerUsd: 0.75 });
    // The active milestone's planner turns count whatever their time: its kept total.
    expect(costs.get(2)).toEqual({ usd: 3.25, tasksUsd: 1.25, plannerUsd: 2 });
    expect(asked).toEqual([{ from: '2026-11-24', to: '2026-11-30', tzOffset: 0, unit: 'day' }]);
  });

  it('counts the subtasks of an epic done in the range with it, and only those created in the range otherwise', async () => {
    const done = task(1, 1, '2026-11-26T10:00:00.000Z');
    const open = task(2, 2, null);
    const runs = [run(1, null, 0.5, 2), run(11, 1, 0.75), run(2, null, 0.25, 9), run(21, 2, 1)];

    const costs = await costsInRange(readsOf(runs).reads, range([done, open]), MILESTONES, KEPT);

    expect(costs.get(1)?.tasksUsd).toBe(2.5);
    expect(costs.get(2)?.tasksUsd).toBe(1.25);
  });

  it('leaves out a run that holds no task of a milestone, and gives zeros for a milestone with no run', async () => {
    const costs = await costsInRange(readsOf([run(7, null, 3)]).reads, range([task(1, 1, null)]), MILESTONES, KEPT);

    expect(costs.get(1)).toEqual({ usd: 0, tasksUsd: 0, plannerUsd: 0 });
  });
});
