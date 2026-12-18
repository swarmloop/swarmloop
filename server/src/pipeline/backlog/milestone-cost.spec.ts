import { TAKES_LONGER, WAITS_FOR_YOU, type RunEta } from '../../contract/views/eta';
import { emptyTable } from '../../eta/eta.spec-helpers';
import { etaAfter } from '../../eta/run-eta';
import { milestoneCost, milestoneEta, type MilestoneTask } from './milestone-cost';

describe('milestoneCost', () => {
  const tasks = [
    { milestoneId: 1, usd: 3.5 },
    { milestoneId: 1, usd: 1 },
    { milestoneId: 2, usd: 7 },
    { milestoneId: null, usd: 11 },
  ];

  it('adds the planner turns stored with the milestone to its tasks, which hold their subtasks', () => {
    expect(milestoneCost(1, tasks, new Map([[1, 0.5]]))).toEqual({ usd: 5, tasksUsd: 4.5, plannerUsd: 0.5 });
  });

  it('counts a turn in no milestone it was not stored with, and a backlog item in none', () => {
    expect(milestoneCost(2, tasks, new Map([[1, 0.5]]))).toEqual({ usd: 7, tasksUsd: 7, plannerUsd: 0 });
  });
});

describe('milestoneEta', () => {
  const MIN = 60_000;
  const NOW = '2026-01-01T00:00:00.000Z';
  const table = { ...emptyTable(), subtask: { steps: {}, visits: {}, whole: 10 * MIN } };
  const task = (slug: string, depends: string[] = [], runKey: string | null = null): MilestoneTask => ({
    slug,
    status: 'running',
    depends,
    runKey,
  });
  const eta = (tasks: MilestoneTask[], etas: Record<string, RunEta> = {}) =>
    milestoneEta(tasks, new Map(Object.entries(etas)), table, 3, NOW);

  it('gives the longest chain of the open tasks, a task not started taking the whole-run number', () => {
    const tasks = [task('a', [], 'run-a'), task('b', ['a'])];

    expect(eta(tasks, { 'run-a': etaAfter(5 * MIN, NOW) })?.leftMs).toBe(15 * MIN);
  });

  it('gives none when no task is open', () => {
    expect(eta([{ ...task('a'), status: 'merged' }])).toBeNull();
  });

  it('takes longer than usual when its longest chain holds a run that does, and gives a time when that run is off it', () => {
    const slow = { 'run-a': TAKES_LONGER };

    expect(eta([task('a', [], 'run-a'), task('b', ['a'])], slow)).toEqual(TAKES_LONGER);
    expect(eta([task('a', [], 'run-a'), task('b'), task('c', ['b'])], slow)?.leftMs).toBe(20 * MIN);
  });

  it('waits for a person when a run does, before it takes longer than usual', () => {
    const tasks = [task('a', [], 'run-a'), task('b', [], 'run-b')];

    expect(eta(tasks, { 'run-a': TAKES_LONGER, 'run-b': WAITS_FOR_YOU })).toEqual(WAITS_FOR_YOU);
  });
});
