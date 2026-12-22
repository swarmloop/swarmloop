import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { HostUnavailable } from '../../../core/errors/swarmloop-error';
import type { CodeHost, PipelineJob } from '../../../integrations/code-host/code-host';
import type { StepContext } from '../../step-core';
import type { Failure, Seen } from '../report/report';
import { rerunFailedOnce, rerunReason, type RerunDeps } from './rerun-failed';

const KEY = 'PROJ-410';
const SHA = 'a'.repeat(40);
const root = mkdtempSync(join(tmpdir(), 'swarmloop-rerun-'));

function job(name: string, status: string): PipelineJob {
  return { id: name.length, name, stage: 'test', status, allowFailure: false };
}

/** One pipeline of the project, failed (run 9), with the given jobs. */
function seenWith(jobs: PipelineJob[]): Seen[] {
  const url = 'https://gitlab.example/group/demo/-/pipelines/9';
  return [
    {
      project: 'group/demo',
      id: 9,
      sha: SHA,
      url,
      status: 'failed',
      jobs,
      runs: [{ id: 9, status: 'failed', url, jobs }],
      checks: [],
    },
  ];
}

function failureOf(name: string, trace: string): Failure {
  return { project: 'group/demo', pipelineId: 9, name, stage: 'test', url: '', trace };
}

/** The changed files of the run: `changed`, or null when they are not known. */
function depsWith(changed: string[] | null): RerunDeps {
  return { root, changedFiles: async () => changed };
}

/** The failed log a return writes for `unit (1)` of pipeline 9: the one the guard reads on a later visit. */
const LOG_UNIT_1 = 'result: fail\nproject: group/demo\npipeline: 9\njob: unit (1)\nstage: test\n';

/** A run context; `previous` is the pipeline log the step reads back (empty when none was written). */
function contextOf(auto: boolean, previous = '') {
  const writes: string[] = [];
  const ctx = {
    opened: { run: { key: KEY, activeAttempt: 'attempt-1' } },
    options: { auto },
    activity: async (_title: string, fn: () => Promise<unknown>) => fn(),
    reread: async () => previous,
    write: async (_artifact: unknown, value: string) => {
      writes.push(value);
    },
  } as unknown as StepContext;
  return { ctx, writes };
}

/** A host that records each run it is asked to re-run; `fail` makes every call refuse with `error`. */
function hostWith(error?: Error) {
  const reruns: { project: string; id: number }[] = [];
  const host = {
    rerunFailedJobs: async (project: string, id: number) => {
      if (error) throw error;
      reruns.push({ project, id });
    },
  } as unknown as CodeHost;
  return { host, reruns };
}

const matrix = seenWith([job('unit (1)', 'failed'), job('unit (2)', 'success')]);
const single = seenWith([job('unit', 'failed')]);

describe('rerunReason', () => {
  it('names a flaky suspect for an automatic visit when a matrix sibling passed', async () => {
    const { ctx } = contextOf(true);
    const failures = [failureOf('unit (1)', 'unit.test.ts failed')];
    expect(await rerunReason(depsWith(['unit.test.ts']), ctx, matrix, failures)).toBe('flaky-suspect');
  });

  it('names a flaky suspect for an automatic visit when the log names no file the run changed', async () => {
    const { ctx } = contextOf(true);
    const failures = [failureOf('unit', 'unit.test.ts failed')];
    expect(await rerunReason(depsWith(['code.ts']), ctx, single, failures)).toBe('flaky-suspect');
  });

  it('names no reason for an automatic visit when the log names a changed file and no sibling passed', async () => {
    const { ctx } = contextOf(true);
    const failures = [failureOf('unit', 'unit.test.ts failed')];
    expect(await rerunReason(depsWith(['unit.test.ts']), ctx, single, failures)).toBeNull();
  });

  it('names no reason for an automatic visit when the log names a changed source file that is no test', async () => {
    const { ctx } = contextOf(true);
    const failures = [failureOf('lint', 'src/code.ts:3:1 error: unused variable')];
    expect(await rerunReason(depsWith(['src/code.ts']), ctx, single, failures)).toBeNull();
  });

  it('names no reason for an automatic visit when the changed files are not known and no sibling passed', async () => {
    const { ctx } = contextOf(true);
    const failures = [failureOf('unit', 'unit.test.ts failed')];
    expect(await rerunReason(depsWith(null), ctx, single, failures)).toBeNull();
  });

  it('resumes a run for a visit that is not automatic, whatever failed', async () => {
    const { ctx } = contextOf(false);
    const failures = [failureOf('unit', 'unit.test.ts failed')];
    expect(await rerunReason(depsWith(['unit.test.ts']), ctx, single, failures)).toBe('resume');
  });

  it('names no reason for an automatic visit when the latest log already names the failed job of this pipeline', async () => {
    const { ctx } = contextOf(true, LOG_UNIT_1);
    const failures = [failureOf('unit (1)', 'unit.test.ts failed')];
    expect(await rerunReason(depsWith(['unit.test.ts']), ctx, matrix, failures)).toBeNull();
  });

  it('names a flaky suspect again for an automatic visit when the latest log is another pipeline (a new commit)', async () => {
    const { ctx } = contextOf(true, LOG_UNIT_1.replace('pipeline: 9', 'pipeline: 8'));
    const failures = [failureOf('unit (1)', 'unit.test.ts failed')];
    expect(await rerunReason(depsWith(['unit.test.ts']), ctx, matrix, failures)).toBe('flaky-suspect');
  });

  it('names a flaky suspect for an automatic visit when the latest log lacks one of two failed jobs', async () => {
    const { ctx } = contextOf(true, LOG_UNIT_1);
    const withLint = seenWith([job('unit (1)', 'failed'), job('unit (2)', 'success'), job('lint', 'failed')]);
    const failures = [failureOf('unit (1)', 'unit.test.ts failed'), failureOf('lint', 'src/code.ts failed')];
    expect(await rerunReason(depsWith(['unit.test.ts']), ctx, withLint, failures)).toBe('flaky-suspect');
  });

  it('names a flaky suspect for an automatic visit when the latest log is not a failed log', async () => {
    const failures = [failureOf('unit (1)', 'unit.test.ts failed')];
    const rebased = contextOf(true, LOG_UNIT_1.replace('result: fail', 'result: rebase'));
    expect(await rerunReason(depsWith(['unit.test.ts']), rebased.ctx, matrix, failures)).toBe('flaky-suspect');
    const none = contextOf(true);
    expect(await rerunReason(depsWith(['unit.test.ts']), none.ctx, matrix, failures)).toBe('flaky-suspect');
  });

  it('resumes a run whose latest log already names the failed job, so a Resume re-runs once more', async () => {
    const { ctx } = contextOf(false, LOG_UNIT_1);
    const failures = [failureOf('unit (1)', 'unit.test.ts failed')];
    expect(await rerunReason(depsWith(['unit.test.ts']), ctx, matrix, failures)).toBe('resume');
  });

  it('names no reason when only app checks failed', async () => {
    const { ctx } = contextOf(false);
    const check = { ...failureOf('CodeQL / scan', 'alert'), check: true as const };
    expect(await rerunReason(depsWith(null), ctx, single, [check])).toBeNull();
  });
});

describe('rerunFailedOnce', () => {
  it('writes the failed log and runs the failed jobs of the run once, with the same values', async () => {
    const { ctx, writes } = contextOf(false);
    const { host, reruns } = hostWith();
    const failures = [failureOf('unit', 'unit.test.ts failed')];
    expect(await rerunFailedOnce(depsWith(null), ctx, single, host, failures, 'resume')).toBe(true);
    expect(reruns).toEqual([{ project: 'group/demo', id: 9 }]);
    expect(writes[0]).toContain('result: fail');
    expect(writes[0]).toContain('pipeline: 9');
  });

  it('asks only the run that holds a failed job, not a canceled run of another project', async () => {
    const { ctx } = contextOf(false);
    const { host, reruns } = hostWith();
    const canceled: Seen = {
      project: 'group/web',
      id: 10,
      sha: 'b'.repeat(40),
      url: '',
      status: 'canceled',
      jobs: [],
      runs: [{ id: 10, status: 'canceled', url: '', jobs: [] }],
      checks: [],
    };
    const failures = [failureOf('unit', 'unit.test.ts failed')];
    expect(await rerunFailedOnce(depsWith(null), ctx, [...single, canceled], host, failures, 'resume')).toBe(true);
    expect(reruns).toEqual([{ project: 'group/demo', id: 9 }]);
  });

  it('is refused when the host refuses the re-run, and when a log is unreadable', async () => {
    const refused = contextOf(false);
    const { host } = hostWith(new Error('the run is locked'));
    expect(await rerunFailedOnce(depsWith(null), refused.ctx, single, host, [failureOf('unit', 'x')], 'resume')).toBe(
      false,
    );
    expect(refused.writes).toEqual([]);
    const unreadable = contextOf(false);
    const { host: idle, reruns } = hostWith();
    const lost = { ...failureOf('unit', ''), unavailable: 'no log' };
    expect(await rerunFailedOnce(depsWith(null), unreadable.ctx, single, idle, [lost], 'resume')).toBe(false);
    expect(reruns).toEqual([]);
  });

  it('lets a host outage through as the outage wait, and writes no log so the next visit asks again', async () => {
    const { ctx, writes } = contextOf(false);
    const outage = new HostUnavailable('gitlab.example', 'HTTP 503', new Date().toISOString());
    const { host } = hostWith(outage);
    await expect(
      rerunFailedOnce(depsWith(null), ctx, single, host, [failureOf('unit', 'x')], 'resume'),
    ).rejects.toThrow(outage);
    expect(writes).toEqual([]);
  });
});
