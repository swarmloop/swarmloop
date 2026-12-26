import type {
  CheckRow,
  CiJobRow,
  ChecksReportRows,
  FinishedReportRun,
} from '../../../history/checks-figures/report-inputs';
import { checkName, checkRanMs, checkWaitMs, checksReport } from './report-figures';
import type { ReportFigures } from './report-figures';

const MINUTE = 60_000;
const BASE = Date.parse('2026-12-20T10:00:00.000Z');

/** The ISO time this many minutes after the base. */
function at(minutes: number): string {
  return new Date(BASE + minutes * MINUTE).toISOString();
}

const RUNS: FinishedReportRun[] = [
  { id: 1, key: 'run-1', doneAt: at(300), checksMs: 10 * MINUTE, ciMs: 20 * MINUTE },
  { id: 2, key: 'run-2', doneAt: at(400), checksMs: 30 * MINUTE, ciMs: 40 * MINUTE },
];

/** A check row that waited `wait` minutes for a place and then ran for `ran` minutes. */
function check(runId: number, name: string, wait: number, ran: number, extra: Partial<CheckRow> = {}): CheckRow {
  return {
    runId,
    attemptId: `attempt-${runId}`,
    command: `npm run ${name}`,
    name,
    commandIndex: 0,
    queuedAt: at(0),
    startedAt: at(wait),
    endedAt: at(wait + ran),
    cores: 4,
    browserCores: 0,
    ...extra,
  };
}

function job(
  runId: number,
  name: string,
  ran: number,
  endedAt: number | null,
  extra: Partial<CiJobRow> = {},
): CiJobRow {
  return {
    runId,
    project: 'org/web',
    jobId: name === 'test' ? 1 : 2,
    name,
    result: 'success',
    durationMs: ran * MINUTE,
    queuedMs: null,
    startedAt: null,
    endedAt: endedAt === null ? null : at(endedAt),
    steps: null,
    ...extra,
  };
}

function step(name: string, minutes: number, setUp: boolean, result = 'success') {
  return { name, ms: minutes * MINUTE, setUp, result };
}

function rows(extra: Partial<ChecksReportRows>): ChecksReportRows {
  return { checks: [], samples: [], visits: [], loops: [], flaky: [], jobs: [], ...extra };
}

/** Two runs: a browser check that cost 2 minutes of waiting and one return, a format check that waited 200 minutes, a lint. */
function twoRuns(): ChecksReportRows {
  return rows({
    checks: [
      check(1, 'browser', 2, 10, { browserCores: 2 }),
      check(2, 'browser', 0, 20, { browserCores: 2 }),
      check(1, 'format', 200, 1, { commandIndex: 2, cores: null }),
      check(1, 'lint', 0, 1, { commandIndex: 1 }),
      check(2, 'lint', 0, 3, { commandIndex: 1 }),
    ],
    samples: [
      { attemptId: 'attempt-1', source: '0', cpuPercent: 100 },
      { attemptId: 'attempt-2', source: '0', cpuPercent: 100 },
      { attemptId: 'attempt-1', source: 'renderer:0', cpuPercent: 200 },
      { attemptId: 'attempt-1', source: '1', cpuPercent: 50 },
      { attemptId: 'attempt-9', source: '0', cpuPercent: 900 },
    ],
    visits: [
      { runId: 1, step: 'implement', durationMs: 60 * MINUTE },
      { runId: 2, step: 'implement', durationMs: 60 * MINUTE },
      { runId: 1, step: 'checks', durationMs: 10 * MINUTE },
      { runId: 2, step: 'checks', durationMs: 10 * MINUTE },
      { runId: 1, step: 'pipeline', durationMs: 20 * MINUTE },
      { runId: 2, step: 'pipeline', durationMs: 20 * MINUTE },
    ],
    loops: [
      { runId: 1, counter: 'checks', commands: ['npm run browser'], jobs: [] },
      { runId: 1, counter: 'pipeline', commands: [], jobs: ['test'] },
    ],
    flaky: [
      { runKey: 'run-1', project: 'web', test: 'browser' },
      { runKey: 'run-1', project: 'org/web', test: 'browser' },
      { runKey: 'run-2', project: 'org/web', test: 'test' },
    ],
    jobs: [
      job(1, 'test', 10, 100, {
        result: 'failed',
        queuedMs: 1 * MINUTE,
        steps: [step('Install', 2, true), step('Run tests', 8, false, 'failure')],
      }),
      job(2, 'test', 20, 200, {
        queuedMs: 3 * MINUTE,
        steps: [step('Install', 4, true), step('Run tests', 16, false)],
      }),
      job(1, 'lint', 5, 50, { result: 'failed' }),
      job(2, 'lint', 5, 150),
    ],
  });
}

describe('checksReport', () => {
  const report = checksReport({ repository: 'web', runs: RUNS, rows: twoRuns(), recorded: [] }, null, null);

  it('takes the median minutes a run spent in checks and in CI from its kept figures', () => {
    expect([report.runs, report.checksMedianMs, report.ciMedianMs]).toEqual([2, 20 * MINUTE, 30 * MINUTE]);
  });

  it('gives a browser check its runs, minutes, wait, cores held and used, and the cores of its browser', () => {
    const browser = report.checks.find((line) => line.name === 'browser');
    expect(browser).toMatchObject({
      runs: 2,
      medianMs: 15 * MINUTE,
      longestMs: 20 * MINUTE,
      waitMs: 2 * MINUTE,
      coresHeld: 4,
      coresUsed: 1,
      browserCoresHeld: 2,
      browserCoresUsed: 2,
    });
  });

  it('counts a return of a check through its command text and a pass after a failure on the same files', () => {
    const browser = report.checks.find((line) => line.name === 'browser');
    expect(browser).toMatchObject({ returns: 1, flakyPasses: 1 });
    expect(report.checks.find((line) => line.name === 'lint')).toMatchObject({ returns: 0, flakyPasses: 0 });
  });

  it('reads the cores a check used from the samples of its own command only, and none without a sample', () => {
    const lint = report.checks.find((line) => line.name === 'lint');
    expect(lint).toMatchObject({ coresUsed: 0.5, browserCoresHeld: null, browserCoresUsed: null });
    expect(report.checks.find((line) => line.name === 'format')).toMatchObject({ coresHeld: null, coresUsed: null });
  });

  it('gives a CI job its minutes split into set-up and own commands, its wait, its return and the step that failed', () => {
    expect(report.jobs.find((line) => line.name === 'test')).toMatchObject({
      medianMs: 15 * MINUTE,
      longestMs: 20 * MINUTE,
      setUpMs: 3 * MINUTE,
      ownMs: 12 * MINUTE,
      waitMs: 4 * MINUTE,
      returns: 1,
      failedSteps: ['Run tests'],
      rerunPasses: 1,
    });
  });

  it('gives a job whose host lists no steps no set-up or own minutes and no failed step', () => {
    expect(report.jobs.find((line) => line.name === 'lint')).toMatchObject({
      setUpMs: null,
      ownMs: null,
      failedSteps: [],
      waitMs: 0,
    });
  });

  it('names the job that ends last, with its newest row', () => {
    expect(report.jobs.map((line) => [line.name, line.endsLastRuns])).toEqual([
      ['test', 2],
      ['lint', 0],
    ]);
    expect(report.lastJob).toEqual({ name: 'test', runKey: 'run-2', project: 'org/web', jobId: 1 });
  });

  it('orders the lines by the cost of their time, their wait and their returns', () => {
    expect(report.checks.map((line) => line.name)).toEqual(['format', 'browser', 'lint']);
    expect(report.checks.map((line) => line.costMs / MINUTE)).toEqual([201, 102, 4]);
    expect(report.jobs.map((line) => line.costMs / MINUTE)).toEqual([114, 10]);
    expect(report.costliestCheck).toEqual({ name: 'format', runKey: 'run-1', attemptId: 'attempt-1', commandIndex: 2 });
  });

  it('carries the figures of the report before it and the tuning task merged between the two', () => {
    const before: ReportFigures = {
      repository: 'web',
      runs: 20,
      checksMedianMs: 90 * MINUTE,
      ciMedianMs: 60 * MINUTE,
      checks: [],
      jobs: [],
      lastJob: null,
      costliestCheck: null,
    };
    const after = checksReport({ repository: 'web', runs: RUNS, rows: twoRuns(), recorded: [] }, before, 'tune-web');
    expect(after.previous).toBe(before);
    expect(after.tuningBetween).toBe('tune-web');
    expect(report).toMatchObject({ previous: null, tuningBetween: null });
  });

  it('lists the flaky tests recorded for the repository whatever the runs of the report', () => {
    const recorded = [{ id: 7, runKey: 'run-99', test: 'e2e', createdAt: '2026-12-20T10:00:00.000Z' }];
    const listed = checksReport({ repository: 'web', runs: RUNS, rows: twoRuns(), recorded }, null, null);
    expect(listed.flaky).toEqual([{ test: 'e2e', count: 1, runs: ['run-99'], newestId: 7 }]);
    expect(report.flaky).toEqual([]);
  });

  it('names no last job when no job of a run has an end, and gives zero medians for no runs', () => {
    const unended = checksReport(
      {
        repository: 'web',
        runs: RUNS,
        rows: rows({ jobs: [job(1, 'test', 5, null), job(2, 'test', 5, null)] }),
        recorded: [],
      },
      null,
      null,
    );
    expect(unended.lastJob).toBeNull();
    expect(unended.jobs[0].endsLastRuns).toBe(0);
    expect(checksReport({ repository: 'web', runs: [], rows: rows({}), recorded: [] }, null, null)).toMatchObject({
      runs: 0,
      checksMedianMs: 0,
      ciMedianMs: 0,
      checks: [],
      jobs: [],
      costliestCheck: null,
    });
  });
});

describe('cores a check held', () => {
  const held = (checks: CheckRow[]) =>
    checksReport({ repository: 'web', runs: RUNS, rows: rows({ checks }), recorded: [] }, null, null).checks[0];
  const withCores = (cores: Array<number | null>, key: 'cores' | 'browserCores') =>
    cores.map((value, index) => check(index + 1, 'knip', 0, 1, { [key]: value }));

  it('gives the median when most runs held 1 core and a few older ones held 2', () => {
    expect(held(withCores([2, 2, 1, 1, 1], 'cores')).coresHeld).toBe(1);
  });

  it('gives the same number when every run held it', () => {
    expect(held(withCores([3, 3, 3], 'cores')).coresHeld).toBe(3);
  });

  it('gives the browser cores the same way', () => {
    expect(held(withCores([2, 2, 1, 1, 1], 'browserCores')).browserCoresHeld).toBe(1);
    expect(held(withCores([2, 2], 'browserCores')).browserCoresHeld).toBe(2);
  });

  it('gives null for both when no row has the figure', () => {
    expect(held(withCores([null, null], 'cores'))).toMatchObject({ coresHeld: null, browserCoresHeld: null });
  });
});

describe('check measures', () => {
  it('names a check by its name, or its command without one', () => {
    expect(checkName(check(1, 'lint', 0, 1))).toBe('lint');
    expect(checkName(check(1, 'lint', 0, 1, { name: null }))).toBe('npm run lint');
  });

  it('measures the ran and wait times, and gives null when a time is missing', () => {
    const row = check(1, 'lint', 2, 5);
    expect([checkRanMs(row), checkWaitMs(row)]).toEqual([5 * MINUTE, 2 * MINUTE]);
    expect(checkRanMs({ ...row, endedAt: null })).toBeNull();
    expect(checkWaitMs({ ...row, queuedAt: null })).toBeNull();
  });
});
