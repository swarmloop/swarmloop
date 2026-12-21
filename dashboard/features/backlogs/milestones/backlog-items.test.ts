import { describe, expect, it } from 'vitest';
import { backlogView, task } from '../../../test/fixtures/backlog-fixtures';
import { backlogItems, milestoneWord } from './backlog-items';

describe('backlogItems', () => {
  it('is null when no task has no milestone', () => {
    expect(backlogItems(backlogView({ tasks: [task({ milestone: 3 })] }))).toBeNull();
  });

  it('is null for no view', () => {
    expect(backlogItems(null)).toBeNull();
  });

  it('counts the open tasks with no milestone, and all of them in total', () => {
    const view = backlogView({
      tasks: [
        task({ slug: 'open', milestone: null, status: 'waiting', runKey: null }),
        task({ slug: 'merged', milestone: null, status: 'merged', runKey: 'r1', mergedAt: '2026-12-01T10:00:00Z' }),
        task({ slug: 'skipped', milestone: null, status: 'skipped' }),
        task({ slug: 'm3', milestone: 3, status: 'waiting' }),
      ],
    });

    expect(backlogItems(view)).toEqual({ open: 1, total: 3 });
  });

  it('shows zero open when every task with no milestone is settled', () => {
    const view = backlogView({ tasks: [task({ milestone: null, status: 'merged', runKey: 'r1' })] });

    expect(backlogItems(view)).toEqual({ open: 0, total: 1 });
  });
});

describe('milestoneWord', () => {
  it('names a milestone by its number, and a task with no milestone as Backlog items', () => {
    expect(milestoneWord(8)).toBe('M8');
    expect(milestoneWord(null)).toBe('Backlog items');
  });
});
