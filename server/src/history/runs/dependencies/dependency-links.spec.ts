import { dependencyLinks } from './dependency-links';

const RUNS = [
  { id: 1, taskId: 'f95' },
  { id: 2, taskId: 'f121' },
  { id: 3, taskId: null },
  { id: 4, taskId: 'f130' },
];

describe('dependencyLinks', () => {
  it('turns the task ids a run depends on into rows by the runs that hold them', () => {
    expect(dependencyLinks(2, ['f95', 'f130'], RUNS)).toEqual([
      { runId: 2, dependsOnRunId: 1 },
      { runId: 2, dependsOnRunId: 4 },
    ]);
  });

  it('skips an unknown id, the run itself, and gives an id named twice one row', () => {
    expect(dependencyLinks(2, ['nope', 'f121', 'f95', 'f95'], RUNS)).toEqual([{ runId: 2, dependsOnRunId: 1 }]);
  });

  it('gives no row for no ids', () => {
    expect(dependencyLinks(2, [], RUNS)).toEqual([]);
  });
});
