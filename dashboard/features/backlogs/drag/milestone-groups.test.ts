import { describe, expect, it } from 'vitest';
import { backlogView, boardBacklog, milestone, requirement, task } from '../../../test/fixtures/backlog-fixtures';
import { boardGroups, groupMilestone, requirementsMet, taskGroupKey } from './milestone-groups';

function numbers(milestones: ReturnType<typeof milestone>[]): (number | null)[] {
  return boardGroups(backlogView({ milestones, tasks: [] })).map((group) => group.milestone?.number ?? null);
}

describe('boardGroups', () => {
  it('lists active, queued, proposed and accepted milestones, then the backlog items', () => {
    expect(boardGroups(boardBacklog()).map((group) => group.key)).toEqual([
      'tasks:M1',
      'tasks:M2',
      'tasks:M3',
      'tasks:M4',
      'tasks:items',
    ]);
  });

  it('follows the queue from the active milestone, then the proposed ones by number', () => {
    expect(
      numbers([
        milestone({ number: 9, status: 'proposed' }),
        milestone({ number: 7, status: 'queued', queuedAfter: 5 }),
        milestone({ number: 8, status: 'proposed' }),
        milestone({ number: 5, status: 'queued', queuedAfter: 3 }),
        milestone({ number: 3, status: 'active' }),
      ]),
    ).toEqual([3, 5, 7, 8, 9, null]);
  });

  it('appends a queued milestone the chain does not reach by number', () => {
    expect(
      numbers([
        milestone({ number: 3, status: 'active' }),
        milestone({ number: 6, status: 'queued', queuedAfter: 3 }),
        milestone({ number: 5, status: 'queued', queuedAfter: 2 }),
        milestone({ number: 4, status: 'queued', queuedAfter: 1 }),
        milestone({ number: 7, status: 'proposed' }),
      ]),
    ).toEqual([3, 6, 4, 5, 7, null]);
  });

  it('puts the accepted milestones last among the milestones and folded', () => {
    const groups = boardGroups(
      backlogView({
        milestones: [
          milestone({ number: 1, status: 'accepted' }),
          milestone({ number: 2, status: 'active' }),
          milestone({ number: 3, status: 'proposed' }),
        ],
      }),
    );

    expect(groups.map((group) => [group.milestone?.number ?? null, group.folded])).toEqual([
      [2, false],
      [3, false],
      [1, true],
      [null, false],
    ]);
  });

  it('sorts the tasks of a group by position and puts a task with no milestone in the backlog items', () => {
    const groups = boardGroups(
      backlogView({
        tasks: [
          task({ slug: 'b', position: 1 }),
          task({ slug: 'a', position: 0 }),
          task({ slug: 'item', milestone: null }),
        ],
      }),
    );

    expect(groups[0].tasks.map((item) => item.slug)).toEqual(['a', 'b']);
    expect(groups.at(-1)).toMatchObject({ milestone: null, tasks: [expect.objectContaining({ slug: 'item' })] });
  });

  it('counts the requirements of a milestone that are closed', () => {
    const view = backlogView({
      requirements: [
        requirement({ ref: 'M3.R1', status: 'closed' }),
        requirement({ ref: 'M3.R2', status: 'ready' }),
        requirement({ ref: 'M4.R1', milestone: 4, status: 'closed' }),
      ],
    });

    expect(requirementsMet(view, 3)).toEqual({ closed: 1, total: 2 });
    expect(requirementsMet(boardBacklog(), 1)).toEqual({ closed: 7, total: 9 });
  });
});

describe('proposed milestones', () => {
  it('follow their stored chain, not their numbers', () => {
    expect(
      numbers([
        milestone({ number: 3, status: 'proposed', queuedAfter: 5 }),
        milestone({ number: 4, status: 'proposed', queuedAfter: 3 }),
        milestone({ number: 5, status: 'proposed' }),
        milestone({ number: 6, status: 'proposed' }),
      ]),
    ).toEqual([5, 3, 4, 6, null]);
  });
});

describe('task group keys', () => {
  it('name a milestone or the backlog items and read back to their milestone', () => {
    expect(taskGroupKey(4)).toBe('tasks:M4');
    expect(taskGroupKey(null)).toBe('tasks:items');
    expect(groupMilestone('tasks:M4')).toBe(4);
    expect(groupMilestone('tasks:items')).toBeNull();
  });
});
