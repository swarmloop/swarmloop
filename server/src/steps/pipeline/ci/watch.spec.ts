import type { SwarmloopEnv } from '../../../config/env/env';
import { FakeClock } from '../../../core/fake-clock.spec-helpers';
import { AwakeTime } from '../../../core/runtime/awake-time';
import * as delays from '../../../core/runtime/delay';
import { RunStop } from '../../../agent/run/stop';
import type { CodeHost, PipelineRun, PipelineSnapshot } from '../../../integrations/code-host/code-host';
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
