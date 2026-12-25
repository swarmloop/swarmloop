import type { FigureReads, QuarterRow, RunFiguresRow } from '../../../history/kept-figures/figure-reads';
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
    quarters: (range: unknown) => {
      asked.push(range);
      return Promise.resolve([
        ...planner.map((row) => ({ ...row, step: 'Backlog planner' })),
        { milestoneId: 2, usd: 40, step: 'implement' },
      ]);
    },
  } as unknown as FigureReads;
  return { reads, asked, runs: runs as unknown as RunFiguresRow[] };
}

const MILESTONES = [
  { id: 1, status: 'accepted' as const },
  { id: 2, status: 'active' as const },
];
const range = (tasks: StatsTaskRow[], runs: RunFiguresRow[] = []) => ({
  since: SINCE,
  to: '2026-11-30',
  tzOffset: 0,
  tasks,
  runs,
});

describe('costsInRange', () => {
  it('gives the kept totals for all time and reads nothing', async () => {
    const { reads, asked } = readsOf([]);

    const costs = await costsInRange(reads, { ...range([]), since: null }, MILESTONES, KEPT);

    expect(costs).toBe(KEPT);
    expect(asked).toEqual([]);
  });

  it("takes a milestone's tasks from the runs of the range and the planner of an accepted milestone from its quarter rows", async () => {
    const tasks = [task(1, 1, null), task(2, 2, null)];
    const { reads, asked, runs } = readsOf([run(1, null, 0.5), run(2, null, 1.25)], [{ milestoneId: 1, usd: 0.75 }]);

    const costs = await costsInRange(reads, range(tasks, runs), MILESTONES, KEPT);

    expect(costs.get(1)).toEqual({ usd: 1.25, tasksUsd: 0.5, plannerUsd: 0.75 });
    // The active milestone's planner turns count whatever their time: its kept total.
    expect(costs.get(2)).toEqual({ usd: 3.25, tasksUsd: 1.25, plannerUsd: 2 });
    expect(asked).toEqual([{ from: '2026-11-24', to: '2026-11-30', tzOffset: 0, unit: 'day' }]);
  });

  it('counts the subtasks of an epic done in the range with it, and only those created in the range otherwise', async () => {
    const done = task(1, 1, '2026-11-26T10:00:00.000Z');
    const open = task(2, 2, null);
    const { reads, runs } = readsOf([run(1, null, 0.5, 2), run(11, 1, 0.75), run(2, null, 0.25, 9), run(21, 2, 1)]);

    const costs = await costsInRange(reads, range([done, open], runs), MILESTONES, KEPT);

    expect(costs.get(1)?.tasksUsd).toBe(2.5);
    expect(costs.get(2)?.tasksUsd).toBe(1.25);
  });

  it('leaves out a run that holds no task of a milestone, and gives zeros for a milestone with no run', async () => {
    const { reads, runs } = readsOf([run(7, null, 3)]);
    const costs = await costsInRange(reads, range([task(1, 1, null)], runs), MILESTONES, KEPT);

    expect(costs.get(1)).toEqual({ usd: 0, tasksUsd: 0, plannerUsd: 0 });
  });

  it('takes the planner from the quarter rows the range brings and reads none when it has them', async () => {
    const { reads, asked } = readsOf([], [{ milestoneId: 1, usd: 9 }]);
    const held = [{ step: 'Backlog planner', milestoneId: 1, usd: 0.75 }] as unknown as QuarterRow[];

    const costs = await costsInRange(reads, { ...range([]), quarters: held }, MILESTONES, KEPT);

    expect(costs.get(1)?.plannerUsd).toBe(0.75);
    expect(asked).toEqual([]);
  });
});
