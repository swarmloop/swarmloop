import { milestoneWorkDone } from './milestone-work';
import type { SubtaskStatus } from './subtask';

const tasks = (...statuses: SubtaskStatus[]) => statuses.map((status) => ({ status }));

describe('milestoneWorkDone', () => {
  it('is true when every task is merged', () => {
    expect(milestoneWorkDone(tasks('merged', 'merged'))).toBe(true);
  });

  it('counts a skipped task as settled', () => {
    expect(milestoneWorkDone(tasks('merged', 'skipped', 'merged'))).toBe(true);
  });

  it('is false while a task runs', () => {
    expect(milestoneWorkDone(tasks('merged', 'running'))).toBe(false);
  });

  it('is false for a milestone with no tasks', () => {
    expect(milestoneWorkDone([])).toBe(false);
  });
});
