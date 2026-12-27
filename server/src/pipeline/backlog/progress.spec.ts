import { backlogProgress } from './progress';

const milestones = [{ id: 1, number: 1, status: 'active' as const }];
const passing = () => true;

function req(ref: string, status: 'open' | 'ready' | 'closed' = 'open') {
  return { ref, milestoneId: 1, status };
}

describe('backlogProgress', () => {
  it('readies a requirement whose covering tasks are all merged or skipped with one merged, and its milestone', () => {
    const tasks = [
      { covers: ['M1.R1'], milestoneId: 1, status: 'merged' as const, repositories: ['web'] },
      { covers: ['M1.R1'], milestoneId: 1, status: 'skipped' as const, repositories: ['web'] },
    ];
    expect(backlogProgress([req('M1.R1')], milestones, tasks, passing)).toEqual({
      requirements: ['M1.R1'],
      milestones: [1],
    });
  });

  it('keeps a requirement open while a covering task is unfinished, only skipped, or missing', () => {
    const tasks = [
      { covers: ['M1.R1'], milestoneId: 1, status: 'merged' as const, repositories: ['web'] },
      { covers: ['M1.R1'], milestoneId: 1, status: 'running' as const, repositories: ['web'] },
      { covers: ['M1.R2'], milestoneId: 1, status: 'skipped' as const, repositories: ['web'] },
    ];
    const result = backlogProgress([req('M1.R1'), req('M1.R2'), req('M1.R3')], milestones, tasks, passing);
    expect(result).toEqual({ requirements: [], milestones: [] });
  });

  it('does not touch a closed requirement and counts a stored ready one', () => {
    const tasks = [{ covers: ['M1.R2'], milestoneId: 1, status: 'merged' as const, repositories: ['web'] }];
    const result = backlogProgress([req('M1.R1', 'closed'), req('M1.R2', 'ready')], milestones, tasks, passing);
    expect(result).toEqual({ requirements: ['M1.R2'], milestones: [1] });
  });

  it('readies an active milestone whose tasks are all merged or skipped and that has no requirements', () => {
    const tasks = [
      { covers: [], milestoneId: 1, status: 'merged' as const, repositories: ['web'] },
      { covers: [], milestoneId: 1, status: 'skipped' as const, repositories: ['web'] },
    ];
    expect(backlogProgress([], milestones, tasks, passing)).toEqual({ requirements: [], milestones: [1] });
  });

  it('does not ready a milestone with a task still running, or with no work at all', () => {
    const tasks = [
      { covers: [], milestoneId: 1, status: 'merged' as const, repositories: ['web'] },
      { covers: [], milestoneId: 1, status: 'running' as const, repositories: ['web'] },
    ];
    expect(backlogProgress([], milestones, tasks, passing).milestones).toEqual([]);
    expect(backlogProgress([], milestones, [], passing).milestones).toEqual([]);
  });

  it('counts only the milestone own tasks and requirements', () => {
    const tasks = [
      { covers: [], milestoneId: 1, status: 'merged' as const, repositories: ['web'] },
      { covers: [], milestoneId: 2, status: 'running' as const, repositories: ['web'] },
    ];
    expect(backlogProgress([], milestones, tasks, passing).milestones).toEqual([1]);
  });

  it('does not ready a milestone that is not active, or one with an open requirement', () => {
    const tasks = [{ covers: ['M1.R1'], milestoneId: 1, status: 'merged' as const, repositories: ['web'] }];
    expect(
      backlogProgress([req('M1.R1')], [{ id: 1, number: 1, status: 'proposed' }], tasks, passing).milestones,
    ).toEqual([]);
    expect(
      backlogProgress([req('M1.R1')], [{ id: 1, number: 1, status: 'queued' }], tasks, passing).milestones,
    ).toEqual([]);
    expect(backlogProgress([req('M1.R1'), req('M1.R2')], milestones, tasks, passing).milestones).toEqual([]);
  });

  it('keeps a milestone not ready while a merged task names a repository whose main does not pass, and the requirement still closes', () => {
    const tasks = [
      { covers: ['M1.R1'], milestoneId: 1, status: 'merged' as const, repositories: ['web'] },
      { covers: [], milestoneId: 1, status: 'merged' as const, repositories: ['api'] },
    ];
    const result = backlogProgress([req('M1.R1')], milestones, tasks, (repository) => repository === 'web');
    expect(result).toEqual({ requirements: ['M1.R1'], milestones: [] });
  });

  it('does not look at the repository of a skipped task, so the milestone is ready', () => {
    const tasks = [
      { covers: [], milestoneId: 1, status: 'merged' as const, repositories: ['web'] },
      { covers: [], milestoneId: 1, status: 'skipped' as const, repositories: ['api'] },
    ];
    expect(backlogProgress([], milestones, tasks, (repository) => repository === 'web').milestones).toEqual([1]);
  });
});
