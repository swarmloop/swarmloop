import 'reflect-metadata';

import { mkdtemp } from 'fs/promises';

import { tmpdir } from 'os';

import { join } from 'path';

import { RunRepository } from '../../history/runs/run.repository';

import { DocumentRepository } from '../../history/documents/document.repository';

import { PipelineService } from '../../pipeline/pipeline.service';

import * as delays from '../../core/runtime/delay';
import { FetchFailed } from '../../core/errors/swarmloop-error';
import { RunStop } from '../../agent/run/stop';
import { ARTIFACTS } from '../contract/artifacts';

import { appCheck, shot, job, boot, fakeWait, seed } from './pipeline.step.spec-helpers';

const LIMIT = 'The job was not started because your account has reached its spending limit.';

/** The #246 shape: every finished job is green and three never started. */
const NEVER_STARTED = [
  job(1, 'server-test', false, 'queued'),
  job(2, 'dashboard-test', false, 'pending'),
  job(3, 'autofix', false, 'queued'),
];

const rerun = () => jest.fn(() => Promise.resolve({ attempt: 2 }));
const notes = (text = LIMIT) => jest.fn(() => Promise.resolve({ notes: text }));

function pauses(): number[] {
  return jest.mocked(delays.delay).mock.calls.map((item) => item[0]);
}

/**
 * Halts the run inside the pause of `ms`: that pause gets its signal and ends on the halt. The other pauses pass their time
 * on the fake clock at once. `real` is the delay before the fake clock replaced it.
 */
function haltInPause(
  real: typeof delays.delay,
  clock: ReturnType<typeof fakeWait>,
  ms: number,
  halt: () => void,
): void {
  jest.mocked(delays.delay).mockImplementation((pause, signal) => {
    if (!signal) return Promise.reject(new Error('the pause got no signal'));
    if (pause !== ms) {
      clock.advance(pause);
      return Promise.resolve();
    }
    halt();
    return real(pause, signal);
  });
}

describe('pipeline step halted during its waits', () => {
  afterEach(() => jest.restoreAllMocks());

  it('leaves at once when the run is halted in the 1-minute pause, before any re-run', async () => {
    const real = delays.delay;
    const clock = fakeWait();
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-infra-halt-'));
    const read = jest.fn(() => Promise.resolve({ snapshot: shot('failed', NEVER_STARTED) }));
    const rerunFailedJobs = rerun();
    const app = await boot(root, read, jest.fn(), undefined, undefined, undefined, {
      rerunFailedJobs,
      readRunNotes: notes(),
    });
    try {
      await seed(app, 'PROJ-410');
      haltInPause(real, clock, 60_000, () => app.get(RunStop).halt('PROJ-410', { by: 'a person' }));
      await app.get(PipelineService).step('pipeline', 'PROJ-410');
      expect(rerunFailedJobs).not.toHaveBeenCalled();
      expect((await app.get(RunRepository).findRun('PROJ-410'))?.status).toBe('stopped');
    } finally {
      await app.close();
    }
  });

  it('leaves at once when the run is halted in the 5-minute pause, after the first re-run', async () => {
    const real = delays.delay;
    const clock = fakeWait();
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-infra-halt-'));
    const read = jest.fn(() => Promise.resolve({ snapshot: shot('failed', NEVER_STARTED) }));
    const rerunFailedJobs = rerun();
    const app = await boot(root, read, jest.fn(), undefined, undefined, undefined, {
      rerunFailedJobs,
      readRunNotes: notes(),
    });
    try {
      await seed(app, 'PROJ-411');
      haltInPause(real, clock, 300_000, () => app.get(RunStop).halt('PROJ-411', { by: 'a person' }));
      await app.get(PipelineService).step('pipeline', 'PROJ-411');
      expect(rerunFailedJobs).toHaveBeenCalledTimes(1);
      expect((await app.get(RunRepository).findRun('PROJ-411'))?.status).toBe('stopped');
    } finally {
      await app.close();
    }
  });

  it('leaves at once when the run is halted in the cancel pause, naming the pipeline that may still run', async () => {
    const real = delays.delay;
    const clock = fakeWait();
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-infra-halt-'));
    const read = jest.fn(() => Promise.resolve({ snapshot: shot('running', [job(7, 'unit', false, 'in_progress')]) }));
    const cancel = jest.fn(() => Promise.resolve());
    const app = await boot(
      root,
      read,
      jest.fn(),
      'TICK_MS=1\nPIPELINE_TIMEOUT_MS=0\nPIPELINE_START_TIMEOUT_MS=50\n',
      cancel,
    );
    try {
      await seed(app, 'PROJ-412');
      haltInPause(real, clock, 1, () => app.get(RunStop).halt('PROJ-412', { by: 'a person' }));
      const result = await app.get(PipelineService).step('pipeline', 'PROJ-412');
      expect(cancel).toHaveBeenCalled();
      expect((await app.get(RunRepository).findRun('PROJ-412'))?.status).toBe('stopped');
      expect(result.message).toContain('group/demo pipeline 9');
    } finally {
      await app.close();
    }
  });

  it('ends a halt that lands while the cancel call is in flight as stopped, naming the pipeline that may still run', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-infra-halt-'));
    const read = jest.fn(() => Promise.resolve({ snapshot: shot('running', [job(7, 'unit', false, 'in_progress')]) }));
    let runStop: RunStop | undefined;
    const cancel = jest.fn(() => {
      runStop?.halt('PROJ-413', { by: 'a person' });
      return Promise.reject(new Error('the host refused the cancel'));
    });
    const app = await boot(
      root,
      read,
      jest.fn(),
      'TICK_MS=1\nPIPELINE_TIMEOUT_MS=0\nPIPELINE_START_TIMEOUT_MS=50\n',
      cancel,
    );
    try {
      await seed(app, 'PROJ-413');
      runStop = app.get(RunStop);
      const result = await app.get(PipelineService).step('pipeline', 'PROJ-413');
      expect(cancel).toHaveBeenCalledTimes(1);
      expect((await app.get(RunRepository).findRun('PROJ-413'))?.status).toBe('stopped');
      expect(result.message).toContain('group/demo pipeline 9');
      expect(result.message).not.toContain('the host refused the cancel');
    } finally {
      await app.close();
    }
  });

  it('ends a halt that lands while the re-read after a refused cancel is in flight as stopped', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-infra-halt-'));
    let runStop: RunStop | undefined;
    let reads = 0;
    const read = jest.fn(() => {
      reads += 1;
      if (reads === 1) return Promise.resolve({ snapshot: shot('running', [job(7, 'unit', false, 'in_progress')]) });
      runStop?.halt('PROJ-414', { by: 'a person' });
      return Promise.reject(new Error('the re-read was cut'));
    });
    const cancel = jest.fn(() => Promise.reject(new Error('the host refused the cancel')));
    const app = await boot(
      root,
      read,
      jest.fn(),
      'TICK_MS=1\nPIPELINE_TIMEOUT_MS=0\nPIPELINE_START_TIMEOUT_MS=50\n',
      cancel,
    );
    try {
      await seed(app, 'PROJ-414');
      runStop = app.get(RunStop);
      await app.get(PipelineService).step('pipeline', 'PROJ-414');
      expect(cancel).toHaveBeenCalledTimes(1);
      expect((await app.get(RunRepository).findRun('PROJ-414'))?.status).toBe('stopped');
    } finally {
      await app.close();
    }
  });
});

describe('pipeline step on a run that did not run', () => {
  afterEach(() => jest.restoreAllMocks());

  async function blockedRun(statuses: string[], status = 'failed', key = 'PROJ-400') {
    fakeWait();
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-infra-'));
    const jobs = statuses.map((state, index) => job(index + 1, `job-${index + 1}`, false, state));
    const read = jest.fn(() => Promise.resolve({ snapshot: shot(status, jobs) }));
    const trace = jest.fn(() => Promise.resolve({ trace: 'log\n' }));
    const rerunFailedJobs = rerun();
    const app = await boot(root, read, trace, undefined, undefined, undefined, {
      rerunFailedJobs,
      readRunNotes: notes(),
    });
    await seed(app, key);
    const result = await app.get(PipelineService).step('pipeline', key);
    return { app, result, trace, rerunFailedJobs, key };
  }

  it('re-runs at 1 and 5 minutes, then blocks with the jobs and the annotation, and never returns to implement', async () => {
    fakeWait();
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-infra-'));
    const read = jest.fn(() => Promise.resolve({ snapshot: shot('failed', NEVER_STARTED) }));
    const trace = jest.fn();
    const rerunFailedJobs = rerun();
    const app = await boot(root, read, trace, undefined, undefined, undefined, {
      rerunFailedJobs,
      readRunNotes: notes(),
    });
    try {
      await seed(app, 'PROJ-400');
      const result = await app.get(PipelineService).step('pipeline', 'PROJ-400');
      expect(result.exitCode).toBe(1);
      expect(rerunFailedJobs.mock.calls).toEqual([
        ['group/demo', 9],
        ['group/demo', 9],
      ]);
      expect(pauses()).toEqual([60_000, 300_000]);
      expect(trace).not.toHaveBeenCalled();
      const run = await app.get(RunRepository).findRun('PROJ-400');
      expect(run?.status).toBe('waiting');
      expect(run?.currentStep).toBe('pipeline');
      expect(run?.attemptsPipeline).toBe(0);
      const documents = app.get(DocumentRepository);
      const body = await documents.latestBody('PROJ-400', 'pipeline_log');
      expect(body?.split('\n')[0]).toBe(
        `CI_NOT_RUN: CI did not run server-test, dashboard-test, autofix: ${LIMIT} https://gitlab.example/group/demo/-/pipelines/9`,
      );
      expect(body).toContain('job: server-test');
      expect(await documents.latestBody('PROJ-400', ARTIFACTS.return.kind)).toBeNull();
      const issues = await documents.latestBody('PROJ-400', ARTIFACTS.issues.kind);
      expect(JSON.parse(issues ?? '[]').map((issue: { source: string }) => issue.source)).toEqual(['ci-infra']);
    } finally {
      await app.close();
    }
  });

  it('goes on to done without an implement visit when a re-run ends green', async () => {
    fakeWait();
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-infra-green-'));
    let reruns = 0;
    const read = jest.fn(() =>
      Promise.resolve({
        snapshot: reruns === 0 ? shot('failed', NEVER_STARTED) : shot('success', []),
      }),
    );
    const rerunFailedJobs = jest.fn(() => {
      reruns += 1;
      return Promise.resolve({ attempt: 2 });
    });
    const app = await boot(root, read, jest.fn(), undefined, undefined, undefined, { rerunFailedJobs });
    try {
      await seed(app, 'PROJ-401');
      const result = await app.get(PipelineService).step('pipeline', 'PROJ-401');
      expect(result.exitCode).toBe(0);
      expect(rerunFailedJobs.mock.calls).toEqual([['group/demo', 9]]);
      expect(pauses()).toEqual([60_000]);
      const run = await app.get(RunRepository).findRun('PROJ-401');
      expect(run?.status).toBe('done');
      expect(run?.attemptsPipeline).toBe(0);
      expect(await app.get(DocumentRepository).latestBody('PROJ-401', 'return')).toBeNull();
    } finally {
      await app.close();
    }
  });

  it('keeps the failed-job path when one job failed, even with jobs that never ran', async () => {
    fakeWait();
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-infra-failed-'));
    const read = jest.fn(() =>
      Promise.resolve({
        snapshot: shot('failed', [job(7, 'unit', false), job(8, 'lint', false, 'queued')]),
      }),
    );
    const trace = jest.fn(() => Promise.resolve({ trace: 'log 7\n' }));
    const rerunFailedJobs = rerun();
    const app = await boot(root, read, trace, undefined, undefined, undefined, { rerunFailedJobs });
    try {
      await seed(app, 'PROJ-402');
      await app.get(PipelineService).step('pipeline', 'PROJ-402');
      // A Resume runs the failed job again before it returns the run; the queued job does not make it an infra case.
      expect(rerunFailedJobs.mock.calls).toEqual([['group/demo', 9]]);
      expect(trace).toHaveBeenCalledWith('group/demo', 7);
      const run = await app.get(RunRepository).findRun('PROJ-402');
      expect(run?.currentStep).toBe('implement');
      expect(run?.attemptsPipeline).toBe(1);
      const returned = await app.get(DocumentRepository).latestBody('PROJ-402', 'return');
      expect(returned).toContain('job: unit');
      expect(returned).toContain('log 7');
    } finally {
      await app.close();
    }
  });

  it('gives CI_TIMEOUT with the job name for a timed-out job', async () => {
    const { app, trace, rerunFailedJobs, key } = await blockedRun(['timed_out']);
    try {
      expect(trace).not.toHaveBeenCalled();
      expect(rerunFailedJobs.mock.calls).toEqual([
        ['group/demo', 9],
        ['group/demo', 9],
      ]);
      const body = await app.get(DocumentRepository).latestBody(key, 'pipeline_log');
      expect(body).toContain('CI_TIMEOUT: job-1 timed out');
      expect((await app.get(RunRepository).findRun(key))?.status).toBe('waiting');
    } finally {
      await app.close();
    }
  });

  it('treats a canceled job of a canceled pipeline as a run that did not run', async () => {
    const { app, trace, rerunFailedJobs, key } = await blockedRun(['canceled'], 'canceled');
    try {
      expect(trace).not.toHaveBeenCalled();
      expect(rerunFailedJobs.mock.calls).toEqual([
        ['group/demo', 9],
        ['group/demo', 9],
      ]);
      expect(await app.get(DocumentRepository).latestBody(key, 'pipeline_log')).toContain(
        'CI_NOT_RUN: CI did not run job-1',
      );
      expect(await app.get(DocumentRepository).latestBody(key, 'return')).toBeNull();
    } finally {
      await app.close();
    }
  });

  it('blocks with the error text when a re-run cannot be requested', async () => {
    fakeWait();
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-infra-error-'));
    const read = jest.fn(() => Promise.resolve({ snapshot: shot('failed', NEVER_STARTED) }));
    const rerunFailedJobs = jest.fn(() => Promise.reject(new FetchFailed('github pipeline failed: HTTP 403')));
    const app = await boot(root, read, jest.fn(), undefined, undefined, undefined, {
      rerunFailedJobs,
      readRunNotes: notes(''),
    });
    try {
      await seed(app, 'PROJ-403');
      await app.get(PipelineService).step('pipeline', 'PROJ-403');
      expect(rerunFailedJobs.mock.calls).toEqual([['group/demo', 9]]);
      expect((await app.get(RunRepository).findRun('PROJ-403'))?.status).toBe('waiting');
      const body = await app.get(DocumentRepository).latestBody('PROJ-403', 'pipeline_log');
      expect(body).toContain('CI_NOT_RUN: CI did not run server-test, dashboard-test, autofix');
      expect(body).toContain('rerun: group/demo: github pipeline failed: HTTP 403');
    } finally {
      await app.close();
    }
  });

  it('keeps the red path for a run that swarmloop canceled after its own timeout', async () => {
    fakeWait();
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-infra-timeout-'));
    let canceled = false;
    const read = jest.fn(() =>
      Promise.resolve({
        snapshot: canceled
          ? shot('canceled', [job(7, 'unit', false, 'canceled')])
          : shot('running', [job(7, 'unit', false, 'in_progress')]),
      }),
    );
    const cancel = jest.fn(() => {
      canceled = true;
      return Promise.resolve();
    });
    const trace = jest.fn(() => Promise.resolve({ trace: 'log 7\n' }));
    const rerunFailedJobs = rerun();
    const app = await boot(
      root,
      read,
      trace,
      'TICK_MS=1\nPIPELINE_TIMEOUT_MS=0\nPIPELINE_START_TIMEOUT_MS=50\n',
      cancel,
      undefined,
      { rerunFailedJobs },
    );
    try {
      await seed(app, 'PROJ-404');
      await app.get(PipelineService).step('pipeline', 'PROJ-404');
      expect(rerunFailedJobs).not.toHaveBeenCalled();
      expect((await app.get(RunRepository).findRun('PROJ-404'))?.currentStep).toBe('implement');
      const returned = await app.get(DocumentRepository).latestBody('PROJ-404', 'return');
      expect(returned).toContain('job: unit');
      expect(returned).toContain('log 7');
    } finally {
      await app.close();
    }
  });

  it('re-runs only the workflow runs that did not run, never an app check', async () => {
    fakeWait();
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-infra-runs-'));
    const url = 'https://gitlab.example/group/demo/-/pipelines/9';
    const snapshot = {
      ...shot('failed', NEVER_STARTED, [appCheck({ status: 'success' })]),
      runs: [
        { id: 9, status: 'failed', url, jobs: NEVER_STARTED },
        { id: 10, status: 'success', url, jobs: [] },
        { id: 11, status: 'failed', url, jobs: [job(5, 'docs', false, 'queued')] },
      ],
    };
    const read = jest.fn(() => Promise.resolve({ snapshot }));
    const rerunFailedJobs = rerun();
    const app = await boot(root, read, jest.fn(), undefined, undefined, undefined, {
      rerunFailedJobs,
      readRunNotes: notes(),
    });
    try {
      await seed(app, 'PROJ-405');
      await app.get(PipelineService).step('pipeline', 'PROJ-405');
      expect(rerunFailedJobs.mock.calls.slice(0, 2)).toEqual([
        ['group/demo', 9],
        ['group/demo', 11],
      ]);
    } finally {
      await app.close();
    }
  });

  it('returns a failed app check to implement even when a job of the run never started', async () => {
    fakeWait();
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-infra-scan-'));
    const read = jest.fn(() => Promise.resolve({ snapshot: shot('failed', NEVER_STARTED, [appCheck()]) }));
    const rerunFailedJobs = rerun();
    const app = await boot(root, read, jest.fn(), undefined, undefined, undefined, { rerunFailedJobs });
    try {
      await seed(app, 'PROJ-406');
      await app.get(PipelineService).step('pipeline', 'PROJ-406');
      expect(rerunFailedJobs).not.toHaveBeenCalled();
      expect((await app.get(RunRepository).findRun('PROJ-406'))?.currentStep).toBe('implement');
      expect(await app.get(DocumentRepository).latestBody('PROJ-406', 'pipeline_log')).not.toContain('CI_NOT_RUN');
    } finally {
      await app.close();
    }
  });
});
