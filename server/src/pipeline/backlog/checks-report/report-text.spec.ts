import type { CheckLine, ChecksReport, JobLine, ReportFigures } from './report-figures';
import { reportText } from './report-text';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function browserCheck(extra: Partial<CheckLine> = {}): CheckLine {
  return {
    name: 'browser',
    runs: 18,
    medianMs: 15 * MINUTE,
    longestMs: 40 * MINUTE,
    waitMs: 3 * MINUTE,
    coresHeld: 4,
    coresUsed: 1.25,
    browserCoresHeld: 2,
    browserCoresUsed: 2,
    returns: 5,
    flakyPasses: 2,
    costMs: 3 * HOUR,
    ...extra,
  };
}

function testJob(extra: Partial<JobLine> = {}): JobLine {
  return {
    name: 'test',
    medianMs: 12 * MINUTE,
    longestMs: 30 * MINUTE,
    setUpMs: 4 * MINUTE,
    ownMs: 8 * MINUTE,
    waitMs: MINUTE,
    returns: 3,
    failedSteps: ['Run tests'],
    rerunPasses: 1,
    costMs: 2 * HOUR,
    endsLastRuns: 14,
    ...extra,
  };
}

function figures(extra: Partial<ReportFigures> = {}): ReportFigures {
  return {
    repository: 'web',
    runs: 20,
    checksMedianMs: 20 * MINUTE,
    ciMedianMs: 30 * MINUTE,
    checks: [browserCheck()],
    jobs: [testJob()],
    lastJob: { name: 'test', runKey: 'run-9', project: 'org/web', jobId: 4 },
    costliestCheck: { name: 'browser', runKey: 'run-9', attemptId: 'attempt-9', commandIndex: 0 },
    ...extra,
  };
}

function report(extra: Partial<ChecksReport> = {}): ChecksReport {
  return { ...figures(), previous: null, tuningBetween: null, ...extra };
}

describe('reportText', () => {
  it('writes the head, a check with its browser and a job with its steps as plain words', () => {
    expect(reportText(report()).split('\n')).toEqual([
      'Checks and CI of web over the last 20 finished runs: a run spends a median of 20.0 min in checks and 30.0 min in CI',
      'browser: ran 18 times, median 15.0 min, longest 40.0 min, waited 3.0 min for a place, held 4.00 cores and used 1.25 cores; its browser held 2.00 cores and used 2.00 cores; 5 returns; 2 passes after a failure; cost 3.0 h',
      'test: median 12.0 min, longest 30.0 min, set-up 4.0 min and own commands 8.0 min, waited 1.0 min for a runner, 3 returns (failed step: Run tests), 1 passes on a re-run of the same commit, ends last in 14 runs, cost 2.0 h',
      'The job that ends last, and so sets how long CI takes: test',
      'The check that costs most: browser',
      'No report before this one',
    ]);
  });

  it('names each flaky test with how often it was recorded and in which runs, under one heading, in plain words', () => {
    const lines = reportText(
      report({
        flaky: [
          { test: 'e2e', count: 3, runs: ['run-1', 'run-4'], newestId: 9 },
          { test: 'unit (2)', count: 1, runs: ['run-5'], newestId: 11 },
        ],
      }),
    ).split('\n');
    expect(lines.slice(1, 4)).toEqual([
      'Flaky tests and jobs recorded since the last tuning task started, each to be fixed:',
      'e2e: recorded 3 times, in the runs run-1, run-4',
      'unit (2): recorded once, in the runs run-5',
    ]);
  });

  it('writes no flaky line and no heading for none, and reads a report stored without the field as having none', () => {
    expect(reportText(report({ flaky: [] }))).not.toContain('Flaky');
    expect(reportText(report({ flaky: undefined }))).not.toContain('Flaky');
  });

  it('says over how many finished runs a report with fewer than 20 runs was computed', () => {
    expect(reportText(report({ runs: 7 })).split('\n')[0]).toMatch(
      /^Checks and CI of web over the last 7 finished runs:/,
    );
  });

  it('writes a figure it lacks as not measured, and leaves out the browser of a check with none', () => {
    const text = reportText(
      report({
        checks: [browserCheck({ coresUsed: null, browserCoresHeld: null, browserCoresUsed: null })],
        jobs: [testJob({ setUpMs: null, ownMs: null, failedSteps: [] })],
        lastJob: null,
        costliestCheck: null,
      }),
    );
    expect(text).toContain('held 4.00 cores and used not measured; 5 returns');
    expect(text).not.toContain('its browser');
    expect(text).toContain('set-up not measured and own commands not measured');
    expect(text).toContain('3 returns, 1 passes');
    expect(text).toContain('No job ended last in any run');
    expect(text).toContain('No check ran');
  });

  it('puts the figure before beside the figure now, and names the tuning task merged between the two', () => {
    const before = figures({
      checksMedianMs: 45 * MINUTE,
      checks: [browserCheck({ medianMs: 30 * MINUTE, coresUsed: 0.5, browserCoresUsed: 1 })],
      jobs: [testJob({ setUpMs: 9 * MINUTE })],
    });
    const lines = reportText(report({ previous: before, tuningBetween: 'tune-web' })).split('\n');
    expect(lines[0]).toContain(
      'a median of 20.0 min (before: 45.0 min) in checks and 30.0 min (before: 30.0 min) in CI',
    );
    expect(lines[1]).toContain('median 15.0 min (before: 30.0 min)');
    expect(lines[1]).toContain('used 1.25 cores (before: 0.50 cores)');
    expect(lines[1]).toContain(
      'its browser held 2.00 cores (before: 2.00 cores) and used 2.00 cores (before: 1.00 cores)',
    );
    expect(lines[2]).toContain('set-up 4.0 min (before: 9.0 min)');
    expect(lines.at(-1)).toBe('Tuning task merged between the two reports: tune-web');
  });

  it('gives a line the report before did not hold no before figure, and says when no task was merged', () => {
    const lines = reportText(report({ previous: figures({ checks: [], jobs: [] }) })).split('\n');
    expect(lines[1]).not.toContain('before:');
    expect(lines[2]).not.toContain('before:');
    expect(lines.at(-1)).toBe('No tuning task merged since the report before');
  });

  it('holds no JSON, list or empty value', () => {
    const text = reportText(
      report({
        previous: figures(),
        tuningBetween: 'tune-web',
        checks: [
          browserCheck({ coresHeld: null, coresUsed: null }),
          browserCheck({ name: 'lint', browserCoresHeld: null }),
        ],
      }),
    );
    expect(text).not.toMatch(/[{}[\]]|null|undefined|NaN/);
  });
});
