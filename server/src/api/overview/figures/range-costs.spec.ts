import type { FigureReads, QuarterRow } from '../../../history/kept-figures/figure-reads';
import { costsInRange } from './range-costs';

const SINCE = '2026-11-24T00:00:00.000Z';
const KEPT = new Map([
  [1, { usd: 5, tasksUsd: 4, plannerUsd: 1 }],
  [2, { usd: 9, tasksUsd: 7, plannerUsd: 2 }],
]);

/** A FigureReads that answers the planner quarter rows it is given, and notes the quarter range it is asked. */
function readsOf(planner: { milestoneId: number | null; usd: number }[] = []) {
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
  return { reads, asked };
}

const MILESTONES = [
  { id: 1, status: 'accepted' as const },
  { id: 2, status: 'active' as const },
];
const range = (spent: [number, number][] = []) => ({
  since: SINCE,
  to: '2026-11-30',
  tzOffset: 0,
  spent: new Map(spent),
});

describe('costsInRange', () => {
  it('gives the kept totals for all time and reads nothing', async () => {
    const { reads, asked } = readsOf();

    const costs = await costsInRange(reads, { ...range(), since: null }, MILESTONES, KEPT);

    expect(costs).toBe(KEPT);
    expect(asked).toEqual([]);
  });

  it("takes a milestone's tasks from what its runs spent in the range and the planner of an accepted milestone from its quarter rows", async () => {
    const { reads, asked } = readsOf([{ milestoneId: 1, usd: 0.75 }]);

    const costs = await costsInRange(
      reads,
      range([
        [1, 0.5],
        [2, 1.25],
      ]),
      MILESTONES,
      KEPT,
    );

    expect(costs.get(1)).toEqual({ usd: 1.25, tasksUsd: 0.5, plannerUsd: 0.75 });
    // The active milestone's planner turns count whatever their time: its kept total.
    expect(costs.get(2)).toEqual({ usd: 3.25, tasksUsd: 1.25, plannerUsd: 2 });
    expect(asked).toEqual([{ from: '2026-11-24', to: '2026-11-30', tzOffset: 0, unit: 'day' }]);
  });

  it('gives zeros for a milestone whose runs spent nothing in the range', async () => {
    const { reads } = readsOf();
    const costs = await costsInRange(reads, range([[2, 3]]), MILESTONES, KEPT);

    expect(costs.get(1)).toEqual({ usd: 0, tasksUsd: 0, plannerUsd: 0 });
  });

  it('takes the planner from the quarter rows the range brings and reads none when it has them', async () => {
    const { reads, asked } = readsOf([{ milestoneId: 1, usd: 9 }]);
    const held = [{ step: 'Backlog planner', milestoneId: 1, usd: 0.75 }] as unknown as QuarterRow[];

    const costs = await costsInRange(reads, { ...range(), quarters: held }, MILESTONES, KEPT);

    expect(costs.get(1)?.plannerUsd).toBe(0.75);
    expect(asked).toEqual([]);
  });
});
