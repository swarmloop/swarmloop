import type { OverviewBlock } from '../../../contract/api';
import { countStatuses } from '../../../contract/steps/status-counts';
import type { SubtaskStatus } from '../../../contract/steps/subtask';
import type { BacklogRecord } from '../../../history/backlog/writers';
import { milestoneCost } from '../../../pipeline/backlog/milestone-cost';
import { blockOf } from '../milestones/block';
import { emptySum } from '../milestones/milestone-sums';
import { timeOf } from '../milestones/milestone-time';
import { taskRow } from '../milestones/task-rows.spec-helpers';
import type { BacklogFactsRead } from './backlog-facts';
import { runRow, WAITS_FOR_YOU } from './run-rows.spec-helpers';
import { allBacklogsOf, scopesOf } from './scopes';

const NOW = Date.parse('2026-11-10T11:30:00.000Z');

const backlog = (id: number, name: string, repositories: string[]): BacklogRecord => ({
  id,
  name,
  owner: 'ada',
  repositories,
  readOnly: [],
  mergeMode: 'green',
  paused: false,
  createdAt: '2026-11-01T00:00:00.000Z',
  changedAt: '2026-11-01T00:00:00.000Z',
  lastMessageAt: null,
});

const milestone = (backlogId: number, id: number, number: number, status: 'active' | 'accepted' | 'queued') => ({
  backlogName: backlogId === 1 ? 'shop' : 'blog',
  backlogId,
  id,
  number,
  title: `Title ${id}`,
  goal: `Goal ${id}, word for word.`,
  status,
});

const FACTS: BacklogFactsRead = {
  backlogs: [backlog(1, 'shop', ['web', 'api']), backlog(2, 'blog', ['site'])],
  milestones: [
    milestone(1, 11, 0, 'accepted'),
    milestone(1, 12, 1, 'active'),
    milestone(1, 13, 2, 'queued'),
    milestone(2, 21, 1, 'queued'),
  ],
  tasks: [],
  mainEvents: [{ backlogId: 1, repository: 'web', kind: 'main-red' }],
  lastMerges: [
    { backlogId: 1, doneAt: '2026-11-10T10:30:00.000Z' },
    { backlogId: 2, doneAt: '2026-11-09T09:00:00.000Z' },
  ],
  readiness: [],
  etas: new Map(),
  costs: new Map(),
};

function block(statuses: SubtaskStatus[], repositories: number): OverviewBlock {
  return blockOf({
    counts: countStatuses(statuses),
    sum: emptySum(),
    time: timeOf({ settled: [], rows: [], status: 'active', now: NOW, eta: null, paused: false }),
    cost: milestoneCost(undefined),
    repositories,
  });
}

const BLOCKS = new Map([
  [11, block(['merged', 'merged'], 2)],
  [12, block(['merged', 'running', 'waiting', 'waiting'], 2)],
  [13, block([], 2)],
  [21, block([], 1)],
]);

const ROWS = [
  taskRow(1, 'merged', { backlogId: 1, milestoneId: 11, doneAt: '2026-11-04T08:00:00.000Z' }),
  taskRow(2, 'merged', { backlogId: 1, milestoneId: 12, doneAt: '2026-11-10T10:30:00.000Z' }),
  taskRow(3, 'running', { backlogId: 1, milestoneId: 12 }),
];

const RUNS = [
  runRow('a', { backlog: { name: 'shop', milestone: 1 } }),
  runRow('b', { backlog: { name: 'blog', milestone: 1 }, ...WAITS_FOR_YOU }),
];

const scopes = () =>
  scopesOf({
    facts: FACTS,
    view: { runs: RUNS },
    blocks: BLOCKS,
    rows: ROWS,
    settled: [],
    now: NOW,
    sentBackOf: () => 0,
  });

describe('scopesOf', () => {
  it('gives one scope per backlog in id order, then All backlogs', () => {
    expect(scopes().map(({ backlog: name }) => name)).toEqual(['shop', 'blog', null]);
  });

  it('gives the active milestone percent, and none for a backlog with no active milestone and for All backlogs', () => {
    expect(scopes().map(({ activePercent, activeMilestone }) => [activePercent, activeMilestone])).toEqual([
      [25, 1],
      [null, null],
      [null, null],
    ]);
  });

  it('gives the latest merge of the scope, in a milestone or not, and the time since it', () => {
    const [shop, blog, all] = scopes();
    expect([shop.lastMergeAt, shop.sinceMergeMs]).toEqual(['2026-11-10T10:30:00.000Z', 3_600_000]);
    // The blog's only merge is a task of no milestone: no milestone row holds it.
    expect([blog.lastMergeAt, blog.sinceMergeMs]).toEqual(['2026-11-09T09:00:00.000Z', 95_400_000]);
    expect(all.lastMergeAt).toBe('2026-11-10T10:30:00.000Z');
  });

  it('picks every milestone, an empty queued one too, by number, word for word, each with its block; none for All backlogs', () => {
    const [shop, blog, all] = scopes();
    expect(shop.milestones.map(({ number, title, goal, status }) => [number, title, goal, status])).toEqual([
      [0, 'Title 11', 'Goal 11, word for word.', 'accepted'],
      [1, 'Title 12', 'Goal 12, word for word.', 'active'],
      [2, 'Title 13', 'Goal 13, word for word.', 'queued'],
    ]);
    expect(shop.milestones[1].block).toBe(BLOCKS.get(12));
    expect(blog.milestones[0].block.tasks).toMatchObject({ total: 0, percent: 0 });
    expect(all.milestones).toEqual([]);
  });

  it('sums the blocks of the milestones into all, and of every backlog for All backlogs', () => {
    const [shop, , all] = scopes();
    expect(shop.all.tasks).toMatchObject({ merged: 3, total: 6, percent: 50, repositories: 2 });
    expect(all.all.tasks).toMatchObject({ merged: 3, total: 6, repositories: 3 });
  });

  it('says a backlog is paused from its own record, and never All backlogs', () => {
    const [shop, blog, all] = scopesOf({
      facts: { ...FACTS, backlogs: FACTS.backlogs.map((one) => ({ ...one, paused: one.name === 'blog' })) },
      view: { runs: RUNS },
      blocks: BLOCKS,
      rows: ROWS,
      settled: [],
      now: NOW,
      sentBackOf: () => 0,
    });
    expect([shop.paused, blog.paused, all.paused]).toEqual([false, true, false]);
    expect(blog.working.runs).toEqual([]);
    expect(shop.working.runs.map(({ key }) => key)).toEqual(['a']);
  });

  it('keeps each scope to its own runs, repositories and main', () => {
    const [shop, blog, all] = scopes();
    expect(shop.working.runs.map(({ key }) => key)).toEqual(['a']);
    expect(blog.state).toEqual({ kind: 'waits', count: 1 });
    expect(all.state).toEqual({ kind: 'waits', count: 1 });
    expect(shop.main).toEqual({ repositories: 2, red: ['web'] });
    expect(blog.main).toEqual({ repositories: 1, red: [] });
    expect(all.main).toEqual({ repositories: 3, red: ['web'] });
  });

  describe('the items: the tasks of a backlog with no milestone', () => {
    const none = { merged: 0, running: 0, waiting: 0, total: 0 };
    const noMilestone = {
      backlogId: 1,
      milestoneId: null,
      milestoneNumber: null,
      milestoneTitle: null,
      milestoneStatus: null,
    };
    const skipped = (id: number) => {
      const row = taskRow(id, 'running', noMilestone);
      return { ...row, taskState: { ...row.taskState, taskStatus: 'skipped' } };
    };
    const withItems = () =>
      scopesOf({
        facts: FACTS,
        view: { runs: RUNS },
        blocks: BLOCKS,
        rows: [
          ...ROWS,
          taskRow(4, 'merged', noMilestone),
          taskRow(5, 'running', noMilestone),
          taskRow(6, 'blocked', noMilestone),
          taskRow(7, 'blocked', noMilestone),
          skipped(8),
        ],
        settled: [],
        now: NOW,
        sentBackOf: () => 0,
      });

    it('counts them as a milestone is counted: skipped left out of the total, and blocked waiting', () => {
      const [shop, blog, all] = withItems();
      expect(shop.items).toEqual({ merged: 1, running: 1, waiting: 2, total: 4 });
      expect(blog.items).toEqual(none);
      expect(all.items).toEqual({ merged: 1, running: 1, waiting: 2, total: 4 });
    });

    it('gives zero counts for every scope when no task is without a milestone', () => {
      expect(scopes().map(({ items }) => items)).toEqual([none, none, none]);
    });

    it('leaves the milestones, their sums and the state chip as they were', () => {
      const [shop] = withItems();
      expect(shop.state).toEqual(scopes()[0].state);
      expect(shop.all).toEqual(scopes()[0].all);
    });
  });
});

describe('allBacklogsOf', () => {
  const [shop, blog] = scopes();
  const sum = (scopeList = [shop, blog], loose = [runRow('c', { ...WAITS_FOR_YOU })], readiness = FACTS.readiness) =>
    allBacklogsOf(scopeList, { runs: loose, readiness, now: NOW, sentBackOf: () => 0 });

  it('gives the scope scopesOf gives last, when the backlog scopes and the runs of none are given', () => {
    const built = scopesOf({
      facts: FACTS,
      view: { runs: [...RUNS, runRow('c', { ...WAITS_FOR_YOU })] },
      blocks: BLOCKS,
      rows: ROWS,
      settled: [],
      now: NOW,
      sentBackOf: () => 0,
    });
    expect(built[2]).toEqual(sum());
  });

  it('sums the repositories, the blocks and the latest merge of the scopes it is given', () => {
    const all = sum([shop]);
    expect(all.main.repositories).toBe(2);
    expect(all.all.tasks).toMatchObject({ merged: 3, total: 6, repositories: 2 });
    expect(all.lastMergeAt).toBe(shop.lastMergeAt);
    expect(sum([shop, blog]).main.repositories).toBe(3);
  });

  it('counts the runs of no backlog among the runs that wait, and a failing readiness item before them', () => {
    expect(sum().state).toEqual({ kind: 'waits', count: 2 });
    const failing = { id: 'docker', status: 'fail', short: 'docker is down' } as (typeof FACTS.readiness)[number];
    expect(sum([shop, blog], [], [failing]).state).toEqual({ kind: 'blocked', why: 'docker is down' });
  });
});
