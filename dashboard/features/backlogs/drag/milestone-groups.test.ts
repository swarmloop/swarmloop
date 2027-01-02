import { describe, expect, it } from 'vitest';
import { backlogView, task } from '../../../test/fixtures/backlog-fixtures';
import { groupMilestone, groupTasks, lastPlaceOf, taskGroupKey } from './milestone-groups';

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

describe('lastPlaceOf', () => {
  it('names the group of a milestone or of the backlog items and an index past any end', () => {
    expect(lastPlaceOf(2)).toEqual({ 'data-drag-group': 'tasks:M2', 'data-drag-index': Number.MAX_SAFE_INTEGER });
    expect(lastPlaceOf(null)['data-drag-group']).toBe('tasks:items');
  });
});
