import {
  attemptOutputPath,
  classifyLegacyName,
  isAttemptId,
  runFileName,
  withoutLaunchMarkers,
} from './legacy-output-name';

describe('legacy output names', () => {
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

  it('names the output file of an attempt under data/', () => {
    expect(attemptOutputPath('/srv', 'PROJ-1', 'implement', 'abc-1')).toBe(
      '/srv/data/PROJ-1-implement-abc-1-output.txt',
    );
  });

  it('drops the launch marker lines and keeps the rest', () => {
    expect(withoutLaunchMarkers('process started\nhello\nprocess started\nworld\n')).toBe('hello\nworld\n');
    expect(withoutLaunchMarkers('no marker here')).toBe('no marker here');
  });

  describe('classifying a file of data/', () => {
    const keys = new Set(['PROJ-1', 'PROJ-1-a', 'backlog-3-planner']);
    const classify = (name: string) => classifyLegacyName(name, keys);

    it('reads a session, a launch count and an output of an attempt', () => {
      expect(classify('PROJ-1-plan-session.json')).toEqual({
        key: 'PROJ-1',
        kind: 'session',
        step: 'plan',
        attemptId: null,
      });
      expect(classify('PROJ-1-implement-launches.txt')).toEqual({
        key: 'PROJ-1',
        kind: 'launches',
        step: 'implement',
        attemptId: null,
      });
      expect(classify('PROJ-1-implement-abc-1-output.txt')).toEqual({
        key: 'PROJ-1',
        kind: 'output',
        step: 'implement',
        attemptId: 'abc-1',
      });
      expect(classify('backlog-3-planner-chat-session.json')?.key).toBe('backlog-3-planner');
    });

    it('reads an output with no attempt, and a reviewer under its own step', () => {
      expect(classify('PROJ-1-research-output.txt')).toMatchObject({
        kind: 'output',
        step: 'research',
        attemptId: null,
      });
      expect(classify('PROJ-1-code-review-code-abc-output.txt')).toMatchObject({
        kind: 'output',
        step: 'code-review-code',
        attemptId: 'abc',
      });
      expect(classify('PROJ-1-code-review-report-output.txt')).toMatchObject({ step: 'code-review-report' });
    });

    it('reads the server-side shell steps as shell outputs, not as agent outputs', () => {
      expect(classify('PROJ-1-setup-output.txt')).toMatchObject({ kind: 'shell-output', step: 'setup' });
      expect(classify('PROJ-1-demo-setup-output.txt')).toMatchObject({ kind: 'shell-output', step: 'setup' });
      expect(classify('PROJ-1-checks-output.txt')).toMatchObject({ kind: 'shell-output', step: 'checks' });
    });

    it('reads a flat check log by the name it keeps in the run folder', () => {
      expect(classify('PROJ-1-checks-att-1-command-3-log.txt')).toMatchObject({
        kind: 'check-log',
        step: 'checks-att-1-command-3',
      });
    });

    it('reads a planner turn transcript by the turn key', () => {
      expect(classify('turn-a-backlog-plan-output.txt')).toMatchObject({ kind: 'planner-transcript', key: 'turn-a' });
    });

    it('gives a file to the key that matches it best, not to a key that is a prefix of it', () => {
      expect(classify('PROJ-1-a-implement-abc-output.txt')).toMatchObject({ key: 'PROJ-1-a', step: 'implement' });
      expect(classify('PROJ-1-implement-abc-output.txt')).toMatchObject({ key: 'PROJ-1' });
    });

    it('does not tell a reviewer sibling step from an attempt of its parent step', () => {
      expect(classify('PROJ-1-code-review-report-output.txt')).toMatchObject({
        step: 'code-review-report',
        attemptId: null,
      });
    });

    it('marks a name whose step does not resolve, and leaves other names to no run', () => {
      expect(classify('PROJ-1-nothing-output.txt')).toMatchObject({ key: 'PROJ-1', kind: 'unknown-step' });
      expect(classify('swarmloop.sqlite')).toBeNull();
      expect(classify('OTHER-1-plan-session.json')).toBeNull();
      expect(classify('PROJ-1--2-plan-session.json')).toBeNull();
    });
  });
});
