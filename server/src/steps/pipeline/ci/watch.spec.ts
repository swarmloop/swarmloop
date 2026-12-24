import type { SwarmloopEnv } from '../../../config/env/env';
import { FakeClock } from '../../../core/fake-clock.spec-helpers';
import { AwakeTime } from '../../../core/runtime/awake-time';
import * as delays from '../../../core/runtime/delay';
import { RunStop } from '../../../agent/run/stop';
import type {
  CodeHost,
  PipelineDiagnosis,
  PipelineRun,
  PipelineSnapshot,
} from '../../../integrations/code-host/code-host';
import type { StepContext } from '../../step-core';
import type { StoredOrigins } from '../report/report';
import { watchCi } from './watch';

const RECORDS = [{ project: 'group/demo', ref: 'feature/PROJ-1', sha: 'a'.repeat(40) }];
const STARTED = [{ project: 'group/demo', id: 9, attempt: 2 }];
const ENV = { TICK_MS: 1000, PIPELINE_START_TIMEOUT_MS: 60000, PIPELINE_TIMEOUT_MS: 60000 } as SwarmloopEnv;

/** The failed run 9 as the host shows it at `attempt`; a run with no attempt when it is left out. */
function failedAt(attempt?: number): { snapshot: PipelineSnapshot } {
  const jobs = [{ id: 7, name: 'unit', stage: 'test', status: 'failed', allowFailure: false }];
  const run: PipelineRun = { id: 9, status: 'failed', url: '', jobs, ...(attempt === undefined ? {} : { attempt }) };
  return { snapshot: { id: 9, status: 'failed', url: '', jobs, runs: [run], checks: [] } };
}

/** A host that answers each read of the branch's pipeline with the next of `answers`. */
function hostReading(...answers: { snapshot: PipelineSnapshot }[]) {
  const readBranchPipeline = jest.fn();
  answers.forEach((answer) => readBranchPipeline.mockResolvedValueOnce(answer));
  return { host: { readBranchPipeline } as unknown as CodeHost, readBranchPipeline };
}

function watch(host: CodeHost, started: typeof STARTED) {
  const clock = new FakeClock();
  jest.spyOn(delays, 'delay').mockImplementation((ms) => {
    clock.advance(ms);
    return Promise.resolve();
  });
  const ctx = { opened: { run: { key: 'PROJ-1' } }, activity: async (_t: string, fn: () => Promise<unknown>) => fn() };
  const deps = { awake: new AwakeTime(clock, ENV.TICK_MS), runStop: new RunStop(), origins: {} as StoredOrigins };
  return watchCi(ctx as unknown as StepContext, RECORDS, ENV, host, deps, undefined, started);
}

describe('watchCi after a re-run request', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('waits while the host still shows the attempt before the re-run, then reads the started attempt', async () => {
    const { host, readBranchPipeline } = hostReading(failedAt(1), failedAt(2));

    const watched = await watch(host, STARTED);

    expect(watched.verdict).toBe('red');
    expect(watched.seen[0]?.runs[0]?.attempt).toBe(2);
    expect(readBranchPipeline).toHaveBeenCalledTimes(2);
  });

  it('reads a red of the started attempt at once', async () => {
    const { host, readBranchPipeline } = hostReading(failedAt(2));

    expect((await watch(host, STARTED)).verdict).toBe('red');
    expect(readBranchPipeline).toHaveBeenCalledTimes(1);
  });

  it('does not hold a run the host reads with no attempt', async () => {
    const { host, readBranchPipeline } = hostReading(failedAt());

    expect((await watch(host, STARTED)).verdict).toBe('red');
    expect(readBranchPipeline).toHaveBeenCalledTimes(1);
  });
});

/** Watches a request that shows no run; the host names the next of `diagnoses` at each look, the last one again after that. */
async function watchNoRun(...diagnoses: PipelineDiagnosis[]) {
  const clock = new FakeClock();
  const start = clock.now();
  jest.spyOn(delays, 'delay').mockImplementation((ms) => {
    clock.advance(ms);
    return Promise.resolve();
  });
  const diagnoseMissingPipeline = jest.fn();
  diagnoses.forEach((diagnosis, index) => {
    if (index < diagnoses.length - 1) diagnoseMissingPipeline.mockResolvedValueOnce(diagnosis);
    else diagnoseMissingPipeline.mockResolvedValue(diagnosis);
  });
  const host = {
    readBranchPipeline: jest.fn().mockResolvedValue({ snapshot: null }),
    diagnoseMissingPipeline,
  } as unknown as CodeHost;
  const ctx = {
    opened: { run: { key: 'PROJ-1' } },
    reread: async () => ['demo'],
    activity: async (_t: string, fn: () => Promise<unknown>) => fn(),
  };
  const origins = { originOf: async () => 'https://gitlab.example/group/demo.git' };
  const deps = { awake: new AwakeTime(clock, ENV.TICK_MS), runStop: new RunStop(), origins };
  const watched = await watchCi(ctx as unknown as StepContext, RECORDS, ENV, host, deps);
  return { verdict: watched.verdict, elapsedMs: clock.now() - start };
}

describe('watchCi when a request shows no run', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('ends the wait at the first look when the host names a merge conflict for a request with no run', async () => {
    expect(await watchNoRun({ reason: 'MR has conflicts', code: 'merge-conflict' })).toEqual({
      verdict: 'absent',
      elapsedMs: 0,
    });
  });

  it('ends the wait at once for a closed request', async () => {
    expect(await watchNoRun({ reason: 'merge request is closed', code: 'closed' })).toEqual({
      verdict: 'absent',
      elapsedMs: 0,
    });
  });

  it('asks the host again at the next look while it names no cause, and ends at the look where it names one', async () => {
    const watched = await watchNoRun(
      { reason: null },
      { reason: 'mergeable not computed yet' },
      { reason: 'PR has merge conflicts', code: 'merge-conflict' },
    );

    expect(watched).toEqual({ verdict: 'absent', elapsedMs: 2 * ENV.TICK_MS });
  });

  it('waits the start timeout when the host never names a cause', async () => {
    expect(await watchNoRun({ reason: null })).toEqual({
      verdict: 'absent',
      elapsedMs: ENV.PIPELINE_START_TIMEOUT_MS,
    });
  });
});
