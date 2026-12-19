import type { OverviewBlock } from '../../../contract/api';
import type { SubtaskStatus } from '../../../contract/steps/subtask';
import type { BacklogRecord } from '../../../history/backlog/writers';
import { blockOf } from '../milestones/block';
import { emptySum } from '../milestones/milestone-sums';
import { timeOf } from '../milestones/milestone-time';
import { taskRow } from '../milestones/task-rows.spec-helpers';
import type { BacklogFactsRead } from './backlog-facts';
import { runRow, WAITS_FOR_YOU } from './run-rows.spec-helpers';
import { scopesOf } from './scopes';

const NOW = Date.parse('2026-11-10T11:30:00.000Z');

const backlog = (id: number, name: string, repositories: string[]): BacklogRecord => ({
  id,
  name,
  owner: 'ada',
  repositories,
  mergeMode: 'green',
  paused: false,
  createdAt: '2026-11-01T00:00:00.000Z',
  changedAt: '2026-11-01T00:00:00.000Z',
  lastMessageAt: null,
});

const milestone = (
  backlogId: number,
  id: number,
  number: number,
  status: 'active' | 'accepted' | 'queued' | 'proposed',
) => ({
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
    milestone(1, 13, 2, 'proposed'),
    milestone(2, 21, 1, 'queued'),
  ],
  mainEvents: [{ backlogId: 1, repository: 'web', kind: 'main-red' }],
  lastMerges: [
    { backlogId: 1, doneAt: '2026-11-10T10:30:00.000Z' },
    { backlogId: 2, doneAt: '2026-11-09T09:00:00.000Z' },
  ],
  readiness: [],
  etas: new Map(),
};

function block(milestoneId: number, statuses: SubtaskStatus[], repositories: number): OverviewBlock {
  return blockOf({
    milestoneId,
    statuses,
    sum: emptySum(),
    time: timeOf({ rows: [], status: 'active', now: NOW, eta: null }),
    turnUsd: new Map(),
    repositories,
  });
}

const BLOCKS = new Map([
  [11, block(11, ['merged', 'merged'], 2)],
  [12, block(12, ['merged', 'running', 'waiting', 'waiting'], 2)],
  [21, block(21, [], 1)],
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
  scopesOf({ facts: FACTS, view: { runs: RUNS }, blocks: BLOCKS, rows: ROWS, now: NOW, sentBackOf: () => 0 });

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

  it('picks every milestone but the proposed, by number, word for word, each with its block; none for All backlogs', () => {
    const [shop, blog, all] = scopes();
    expect(shop.milestones.map(({ number, title, goal, status }) => [number, title, goal, status])).toEqual([
      [0, 'Title 11', 'Goal 11, word for word.', 'accepted'],
      [1, 'Title 12', 'Goal 12, word for word.', 'active'],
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

  it('keeps each scope to its own runs, repositories and main', () => {
    const [shop, blog, all] = scopes();
    expect(shop.working.runs.map(({ key }) => key)).toEqual(['a']);
    expect(blog.state).toEqual({ kind: 'waits', count: 1 });
    expect(all.state).toEqual({ kind: 'waits', count: 1 });
    expect(shop.main).toEqual({ repositories: 2, red: ['web'], green: 0, unchecked: 1 });
    expect(blog.main).toEqual({ repositories: 1, red: [], green: 0, unchecked: 1 });
    expect(all.main).toEqual({ repositories: 3, red: ['web'], green: 0, unchecked: 2 });
  });
});
