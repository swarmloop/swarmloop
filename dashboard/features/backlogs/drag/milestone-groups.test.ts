import { describe, expect, it } from 'vitest';
import { backlogView, task } from '../../../test/fixtures/backlog-fixtures';
import { groupMilestone, groupTasks, taskGroupKey } from './milestone-groups';

describe('groupTasks', () => {
  it('sorts the tasks of a milestone by position and lists the tasks with no milestone apart', () => {
    const view = backlogView({
      tasks: [
        task({ slug: 'b', position: 1 }),
        task({ slug: 'a', position: 0 }),
        task({ slug: 'item', milestone: null }),
      ],
    });

    expect(groupTasks(view, 3).map((item) => item.slug)).toEqual(['a', 'b']);
    expect(groupTasks(view, null).map((item) => item.slug)).toEqual(['item']);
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
