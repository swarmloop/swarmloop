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

  it.each(['', '.', '..', 'a/b', '../x', '/abs', 'a\\b'])('refuses the key %j', (key) => {
    expect(() => runFolder('/srv', key)).toThrow('run folder name is invalid');
    expect(() => runLogsFolder('/srv', key)).toThrow();
    expect(() => runStateFolder('/srv', key)).toThrow();
  });
});
