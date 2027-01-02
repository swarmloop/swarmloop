import { backlogProgress } from './progress';

const milestones = [{ id: 1, number: 1, status: 'active' as const }];
const passing = () => true;

const task = (milestoneId: number, status: 'merged' | 'skipped' | 'running', repositories = ['web']) => ({
  milestoneId,
  status,
  repositories,
});

describe('backlogProgress', () => {
  it('readies an active milestone whose tasks are all merged or skipped', () => {
    const tasks = [task(1, 'merged'), task(1, 'skipped')];
    expect(backlogProgress(milestones, tasks, passing)).toEqual([{ number: 1, workMark: '' }]);
  });

  it('does not ready a milestone with a task still running, or with no task', () => {
    expect(backlogProgress(milestones, [task(1, 'merged'), task(1, 'running')], passing)).toEqual([]);
    expect(backlogProgress(milestones, [], passing)).toEqual([]);
  });

  it('gives the mark of the work with the milestone', () => {
    const marked = [{ id: 1, number: 1, status: 'active' as const, workMark: '7@2026-12-20T10:00:00.000Z' }];
    expect(backlogProgress(marked, [task(1, 'merged')], passing)).toEqual([
      { number: 1, workMark: '7@2026-12-20T10:00:00.000Z' },
    ]);
  });

  it('counts only the milestone own tasks', () => {
    const tasks = [task(1, 'merged'), task(2, 'running')];
    expect(backlogProgress(milestones, tasks, passing)).toEqual([{ number: 1, workMark: '' }]);
  });

  it('does not ready a milestone that is not active', () => {
    const tasks = [task(1, 'merged')];
    expect(backlogProgress([{ id: 1, number: 1, status: 'proposed' }], tasks, passing)).toEqual([]);
    expect(backlogProgress([{ id: 1, number: 1, status: 'queued' }], tasks, passing)).toEqual([]);
  });

  it('keeps a milestone not ready while a merged task names a repository whose main does not pass', () => {
    const tasks = [task(1, 'merged'), task(1, 'merged', ['api'])];
    expect(backlogProgress(milestones, tasks, (repository) => repository === 'web')).toEqual([]);
  });

  it('does not look at the repository of a skipped task, so the milestone is ready', () => {
    const tasks = [task(1, 'merged'), task(1, 'skipped', ['api'])];
    expect(backlogProgress(milestones, tasks, (repository) => repository === 'web')).toEqual([
      { number: 1, workMark: '' },
    ]);
  });
});
