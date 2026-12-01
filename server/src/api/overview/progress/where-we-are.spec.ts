import type { RunSummary } from '../../../contract/api';
import { REASON } from '../../../contract/states/run-state';
import type { SubtaskStatus } from '../../../contract/states/run-state';
import { milestoneCost } from '../../../pipeline/backlog/milestone-cost';
import type { ActiveMilestoneRows } from '../../../history/stats/milestone-tasks';
import { whereWeAre } from './where-we-are';

type Task = ActiveMilestoneRows['tasks'][number];

function run(key: string, extra: Partial<RunSummary> = {}): RunSummary {
  return {
    key,
    name: key,
    title: key,
    status: 'working',
    currentStep: 'implement',
    createdAt: '',
    updatedAt: '',
    stepStartedAt: null,
    durationMs: 0,
    usd: 1,
    state: 'working',
    stateReason: null,
    outcome: null,
    ...extra,
  };
}

const planned = { state: 'waiting' as const, stateReason: { code: REASON.notStarted, message: 'later' } };

function task(n: number, status: SubtaskStatus, extra: Partial<Task> = {}): Task {
  return { key: `k${n}`, slug: `s${n}`, status, depends: [], position: n, runKey: `k${n}`, ...extra };
}

function milestone(tasks: Task[]): ActiveMilestoneRows {
  return { backlog: 'Main', milestone: { id: 7, number: 2, title: 'Second' }, tasks };
}

describe('whereWeAre', () => {
  it('counts tasks by row status, leaves skipped out and rounds the percent', () => {
    const tasks = [
      task(1, 'merged'),
      task(2, 'running'),
      task(3, 'green'),
      task(4, 'pending'),
      task(5, 'waiting'),
      task(6, 'blocked'),
      task(7, 'skipped'),
    ];
    const [result] = whereWeAre([milestone(tasks)], new Map(), new Map());
    expect(result).toMatchObject({
      backlog: 'Main',
      number: 2,
      title: 'Second',
      merged: 1,
      running: 2,
      waiting: 2,
      blocked: 1,
      total: 6,
      percent: 17,
    });
  });

  it('gives 0 percent for a milestone with no counted task', () => {
    expect(whereWeAre([milestone([task(1, 'skipped')])], new Map(), new Map())[0]).toMatchObject({
      total: 0,
      percent: 0,
    });
  });

  it('costs the milestone through milestoneCost with epic totals, own spend, no run and the turns', () => {
    const tasks = [task(1, 'merged'), task(2, 'running'), task(3, 'pending', { runKey: null })];
    const runs = new Map([
      ['k1', run('k1', { usd: 2, epic: { usd: 5, durationMs: 1 } })],
      ['k2', run('k2', { usd: 1.5 })],
    ]);
    const turns = new Map([[7, 0.25]]);
    const [result] = whereWeAre([milestone(tasks)], runs, turns);
    expect(result.cost).toEqual(
      milestoneCost(
        7,
        [
          { milestoneId: 7, usd: 5 },
          { milestoneId: 7, usd: 1.5 },
        ],
        turns,
      ),
    );
    expect(result.cost).toEqual({ usd: 6.75, tasksUsd: 6.5, plannerUsd: 0.25 });
  });

  it('names the first three planned tasks whose depends are merged, by position', () => {
    const tasks = [
      task(6, 'pending', { position: 1 }),
      task(1, 'merged', { position: 9 }),
      task(2, 'pending', { position: 5, depends: ['s1'] }),
      task(3, 'pending', { position: 3, depends: ['s1'] }),
      task(4, 'pending', { position: 4, depends: ['s5'] }),
      task(5, 'pending', { position: 2, depends: ['s2'] }),
      task(7, 'pending', { position: 6, runKey: null }),
      task(8, 'running', { position: 0 }),
      task(9, 'pending', { position: 7 }),
    ];
    const runs = new Map(tasks.map((t) => [t.key, run(t.key, t.status === 'running' ? {} : planned)]));
    runs.set('k1', run('k1', { state: 'done', outcome: 'merged' }));
    expect(whereWeAre([milestone(tasks)], runs, new Map())[0].upNext).toEqual(['k6', 'k3', 'k2']);
  });

  it.each([16, 250])('has the same shape for %i tasks', (count) => {
    const tasks = Array.from({ length: count }, (_, i) => task(i + 1, i < count / 2 ? 'merged' : 'pending'));
    const runs = new Map(tasks.map((t) => [t.key, run(t.key, t.status === 'merged' ? {} : planned)]));
    const [result] = whereWeAre([milestone(tasks)], runs, new Map());
    expect(Object.keys(result).sort()).toEqual(
      [
        'backlog',
        'blocked',
        'cost',
        'merged',
        'number',
        'percent',
        'running',
        'title',
        'total',
        'upNext',
        'waiting',
      ].sort(),
    );
    expect(result).toMatchObject({ total: count, percent: 50 });
    expect(result.upNext).toHaveLength(3);
  });
});
