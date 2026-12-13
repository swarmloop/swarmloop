import { isAttemptId, runFileName } from './run-files';

describe('run files', () => {
  it('names a run file by its key, body and kind', () => {
    expect(runFileName('PROJ-1', 'plan', 'output')).toBe('PROJ-1-plan-output.txt');
    expect(runFileName('PROJ-1', 'plan', 'launches')).toBe('PROJ-1-plan-launches.txt');
    expect(runFileName('PROJ-1', 'plan', 'session')).toBe('PROJ-1-plan-session.json');
  });

  it("tells an attempt id from the start of a sibling step's name", () => {
    expect(isAttemptId('code-review', 'abc-1')).toBe(true);
    expect(isAttemptId('code-review', '')).toBe(false);
    expect(isAttemptId('code-review', 'quality-abc')).toBe(false);
  });
});
