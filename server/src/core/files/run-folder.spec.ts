import { runFolder, runLogsFolder, runStateFolder } from './run-folder';

describe('run folder', () => {
  it('puts every file of a run under data/runs/<key>', () => {
    expect(runFolder('/srv', 'run-7')).toBe('/srv/data/runs/run-7');
    expect(runLogsFolder('/srv', 'run-7')).toBe('/srv/data/runs/run-7/logs');
    expect(runStateFolder('/srv', 'run-7')).toBe('/srv/data/runs/run-7/agent-state');
  });

  it('gives a planner chat key its folder the same way', () => {
    expect(runFolder('/srv', 'backlog-3-planner')).toBe('/srv/data/runs/backlog-3-planner');
  });

  it('gives the longest key a run can have, and a part of a long epic, its folder', () => {
    const longest = `${'a'.repeat(49)}-${'b'.repeat(41)}`;
    const part = 'every-operation-has-a-query-budget-my1wbtzi-backlog-pass-snapshot';
    for (const key of [longest, part]) {
      expect(runFolder('/srv', key)).toBe(`/srv/data/runs/${key}`);
      expect(runLogsFolder('/srv', key)).toBe(`/srv/data/runs/${key}/logs`);
      expect(runStateFolder('/srv', key)).toBe(`/srv/data/runs/${key}/agent-state`);
    }
  });

  it.each(['', '.', '..', 'a/b', '../x', '/abs', 'a\\b', 'a'.repeat(92)])('refuses the key %j', (key) => {
    expect(() => runFolder('/srv', key)).toThrow('run folder name is invalid');
    expect(() => runLogsFolder('/srv', key)).toThrow();
    expect(() => runStateFolder('/srv', key)).toThrow();
  });
});
