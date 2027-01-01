import { TAKES_LONGER, WAITS_FOR_YOU, type RunEta } from '../../contract/views/eta';
import { emptyTable } from '../../eta/eta.spec-helpers';
import { etaAfter } from '../../eta/run-eta';
import type { FigureReads } from '../../history/kept-figures/figure-reads';
import { milestoneCosts, milestoneEta, type MilestoneTask } from './milestone-cost';

describe('milestoneCosts', () => {
  const KEPT: Record<string, { taskUsd: number; plannerUsd: number }> = {
    'milestone:1': { taskUsd: 4.5, plannerUsd: 0.5 },
    'milestone:2': { taskUsd: 7, plannerUsd: 0 },
    'items:9': { taskUsd: 11, plannerUsd: 0 },
  };
  /** A FigureReads that answers the kept totals of the scopes it is asked, and notes what it was asked. */
  const readsOf = () => {
    const asked: string[][] = [];
    const reads = {
      totals: (scopes: string[]) => {
        asked.push(scopes);
        return Promise.resolve(scopes.filter((scope) => scope in KEPT).map((scope) => ({ scope, ...KEPT[scope] })));
      },
    } as unknown as FigureReads;
    return { reads, asked };
  };

  it("takes a milestone's cost and its tasks and planner parts from its kept totals", async () => {
    const { reads, asked } = readsOf();

    const costs = await milestoneCosts(reads, [1, 2]);

    expect(costs.get(1)).toEqual({ usd: 5, tasksUsd: 4.5, plannerUsd: 0.5 });
    expect(costs.get(2)).toEqual({ usd: 7, tasksUsd: 7, plannerUsd: 0 });
    expect(asked).toEqual([['milestone:1', 'milestone:2']]);
  });

  it('gives the cost to a micro-dollar, as a sum of many floats is kept', async () => {
    const reads = {
      totals: () => Promise.resolve([{ scope: 'milestone:4', taskUsd: 0.42 * 3, plannerUsd: 0.1 + 0.2 }]),
    };

    const costs = await milestoneCosts(reads as unknown as FigureReads, [4]);

    expect(costs.get(4)).toEqual({ usd: 1.56, tasksUsd: 1.26, plannerUsd: 0.3 });
  });

  it('gives zeros to a milestone with no kept totals', async () => {
    const { reads } = readsOf();

    expect((await milestoneCosts(reads, [3])).get(3)).toEqual({ usd: 0, tasksUsd: 0, plannerUsd: 0 });
  });

  it('reads nothing for no milestone', async () => {
    const { reads, asked } = readsOf();

    expect((await milestoneCosts(reads, [])).size).toBe(0);
    expect(asked).toEqual([]);
  });
});

describe('milestoneEta', () => {
  const MIN = 60_000;
  const NOW = '2026-01-01T00:00:00.000Z';
  const table = { ...emptyTable(), unstarted: { part: 10 * MIN, task: 20 * MIN } };
  const task = (slug: string, depends: string[] = [], runKey: string | null = null): MilestoneTask => ({
    slug,
    status: 'running',
    depends,
    runKey,
  });
  const eta = (tasks: MilestoneTask[], etas: Record<string, RunEta> = {}) =>
    milestoneEta(tasks, new Map(Object.entries(etas)), table, 3, NOW);

  it('gives the longest chain of the open tasks, a task not started taking the median of top-level runs', () => {
    const tasks = [task('a', [], 'run-a'), task('b', ['a'])];

    expect(eta(tasks, { 'run-a': etaAfter(5 * MIN, NOW) })?.leftMs).toBe(25 * MIN);
  });

  it('gives none when no task is open', () => {
    expect(eta([{ ...task('a'), status: 'merged' }])).toBeNull();
  });

  it('takes longer than usual when its longest chain holds a run that does, and gives a time when that run is off it', () => {
    const slow = { 'run-a': TAKES_LONGER };

    expect(eta([task('a', [], 'run-a'), task('b', ['a'])], slow)).toEqual(TAKES_LONGER);
    expect(eta([task('a', [], 'run-a'), task('b'), task('c', ['b'])], slow)?.leftMs).toBe(40 * MIN);
  });

  it('waits for a person when a run does, before it takes longer than usual', () => {
    const tasks = [task('a', [], 'run-a'), task('b', [], 'run-b')];

    expect(eta(tasks, { 'run-a': TAKES_LONGER, 'run-b': WAITS_FOR_YOU })).toEqual(WAITS_FOR_YOU);
  });
});
