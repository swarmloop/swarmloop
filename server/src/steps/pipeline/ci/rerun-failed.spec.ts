import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { HostUnavailable } from '../../../core/errors/swarmloop-error';
import type { CodeHost, PipelineCheck, PipelineJob } from '../../../integrations/code-host/code-host';
import type { StepOptions } from '../../../core/errors/pipeline-result';
import type { StepContext } from '../../step-core';
import type { Failure, Seen } from '../report/report';
import { rerunFailedOnce, rerunReason, type RerunDeps } from './rerun-failed';

const KEY = 'PROJ-410';
const SHA = 'a'.repeat(40);
const root = mkdtempSync(join(tmpdir(), 'swarmloop-rerun-'));

type JobStatus = PipelineCheck['status'];

/**
 * One pipeline of the project (run 9) in the shape the adapters give: a failed job is in `jobs` and in `checks`, any other
 * job only in `checks`.
 */
function seenWith(entries: [string, JobStatus][]): Seen[] {
  const url = 'https://gitlab.example/group/demo/-/pipelines/9';
  const checks: PipelineCheck[] = entries.map(([name, status], index) => ({
    id: index + 1,
    name,
    app: 'GitLab CI',
    status,
    durationMs: 1000,
    url: '',
    summary: '',
    annotations: [],
    workflow: true,
    counts: true,
    jobId: index + 1,
  }));
  const jobs: PipelineJob[] = checks
    .filter((check) => check.status === 'failed')
    .map((check) => ({ id: check.id, name: check.name, stage: 'test', status: 'failed', allowFailure: false }));
  return [
    {
      project: 'group/demo',
      id: 9,
      sha: SHA,
      url,
      status: 'failed',
      jobs,
      runs: [{ id: 9, status: 'failed', url, jobs }],
      checks,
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
function contextOf(options: StepOptions, previous = '') {
  const writes: string[] = [];
  const ctx = {
    opened: { run: { key: KEY, activeAttempt: 'attempt-1' } },
    options,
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
      return { attempt: 2 };
    },
  } as unknown as CodeHost;
  return { host, reruns };
}

/** The attempt the host's re-run of run 9 started, as `hostWith` answers it. */
const STARTED = [{ project: 'group/demo', id: 9, attempt: 2 }];

const matrix = seenWith([
  ['unit (1)', 'failed'],
  ['unit (2)', 'success'],
]);
const single = seenWith([['unit', 'failed']]);

describe('rerunReason', () => {
  it('names a flaky suspect for an automatic visit when a matrix sibling passed', async () => {
    const { ctx } = contextOf({ auto: true });
    const failures = [failureOf('unit (1)', 'unit.test.ts failed')];
    expect(await rerunReason(depsWith(['unit.test.ts']), ctx, matrix, failures)).toBe('flaky-suspect');
  });

  it('names a flaky suspect for an automatic visit when the log names no file the run changed', async () => {
    const { ctx } = contextOf({ auto: true });
    const failures = [failureOf('unit', 'unit.test.ts failed')];
    expect(await rerunReason(depsWith(['code.ts']), ctx, single, failures)).toBe('flaky-suspect');
  });

  it('names no reason for an automatic visit when the log names a changed file and no sibling passed', async () => {
    const { ctx } = contextOf({ auto: true });
    const failures = [failureOf('unit', 'unit.test.ts failed')];
    expect(await rerunReason(depsWith(['unit.test.ts']), ctx, single, failures)).toBeNull();
  });

  it('names no reason for an automatic visit when the log names a changed source file that is no test', async () => {
    const { ctx } = contextOf({ auto: true });
    const failures = [failureOf('lint', 'src/code.ts:3:1 error: unused variable')];
    expect(await rerunReason(depsWith(['src/code.ts']), ctx, single, failures)).toBeNull();
  });

  it('names no reason for an automatic visit when the changed files are not known and no sibling passed', async () => {
    const { ctx } = contextOf({ auto: true });
    const failures = [failureOf('unit', 'unit.test.ts failed')];
    expect(await rerunReason(depsWith(null), ctx, single, failures)).toBeNull();
  });

  it('resumes a run for a visit that is not automatic, whatever failed', async () => {
    const { ctx } = contextOf({ auto: false });
    const failures = [failureOf('unit', 'unit.test.ts failed')];
    expect(await rerunReason(depsWith(['unit.test.ts']), ctx, single, failures)).toBe('resume');
  });

  it('names no reason for an automatic visit when the latest log already names the failed job of this pipeline', async () => {
    const { ctx } = contextOf({ auto: true }, LOG_UNIT_1);
    const failures = [failureOf('unit (1)', 'unit.test.ts failed')];
    expect(await rerunReason(depsWith(['unit.test.ts']), ctx, matrix, failures)).toBeNull();
  });

  it('names a flaky suspect again for an automatic visit when the latest log is another pipeline (a new commit)', async () => {
    const { ctx } = contextOf({ auto: true }, LOG_UNIT_1.replace('pipeline: 9', 'pipeline: 8'));
    const failures = [failureOf('unit (1)', 'unit.test.ts failed')];
    expect(await rerunReason(depsWith(['unit.test.ts']), ctx, matrix, failures)).toBe('flaky-suspect');
  });

  it('names a flaky suspect for an automatic visit when the latest log lacks one of two failed jobs', async () => {
    const { ctx } = contextOf({ auto: true }, LOG_UNIT_1);
    const withLint = seenWith([
      ['unit (1)', 'failed'],
      ['unit (2)', 'success'],
      ['lint', 'failed'],
    ]);
    const failures = [failureOf('unit (1)', 'unit.test.ts failed'), failureOf('lint', 'src/code.ts failed')];
    expect(await rerunReason(depsWith(['unit.test.ts']), ctx, withLint, failures)).toBe('flaky-suspect');
  });

  it('names a flaky suspect for an automatic visit when the latest log is not a failed log', async () => {
    const failures = [failureOf('unit (1)', 'unit.test.ts failed')];
    const rebased = contextOf({ auto: true }, LOG_UNIT_1.replace('result: fail', 'result: rebase'));
    expect(await rerunReason(depsWith(['unit.test.ts']), rebased.ctx, matrix, failures)).toBe('flaky-suspect');
    const none = contextOf({ auto: true });
    expect(await rerunReason(depsWith(['unit.test.ts']), none.ctx, matrix, failures)).toBe('flaky-suspect');
  });

  it('resumes a run whose latest log already names the failed job, so a Resume re-runs once more', async () => {
    const { ctx } = contextOf({ auto: false }, LOG_UNIT_1);
    const failures = [failureOf('unit (1)', 'unit.test.ts failed')];
    expect(await rerunReason(depsWith(['unit.test.ts']), ctx, matrix, failures)).toBe('resume');
  });

  it('treats a machine start as automatic: names no reason when the latest log already names the failed job of this pipeline', async () => {
    const { ctx } = contextOf({ startBy: 'machine' }, LOG_UNIT_1);
    const failures = [failureOf('unit (1)', 'unit.test.ts failed')];
    expect(await rerunReason(depsWith(['unit.test.ts']), ctx, matrix, failures)).toBeNull();
  });

  it('names a flaky suspect for a machine start when a matrix sibling passed', async () => {
    const { ctx } = contextOf({ startBy: 'machine' });
    const failures = [failureOf('unit (1)', 'unit.test.ts failed')];
    expect(await rerunReason(depsWith(['unit.test.ts']), ctx, matrix, failures)).toBe('flaky-suspect');
  });

  it('resumes a run for a planner start whose latest log already names the failed job', async () => {
    const { ctx } = contextOf({ startBy: 'planner', level: 0 }, LOG_UNIT_1);
    const failures = [failureOf('unit (1)', 'unit.test.ts failed')];
    expect(await rerunReason(depsWith(['unit.test.ts']), ctx, matrix, failures)).toBe('resume');
  });

  it('names a flaky suspect when one seed of three failed', async () => {
    const { ctx } = contextOf({ auto: true });
    const seen = seenWith([
      ['seeds part 1 (seed 1)', 'failed'],
      ['seeds part 1 (seed 2)', 'success'],
      ['seeds part 1 (seed 3)', 'success'],
    ]);
    const failures = [failureOf('seeds part 1 (seed 1)', 'seeds.spec.ts failed')];
    expect(await rerunReason(depsWith(['seeds.spec.ts']), ctx, seen, failures)).toBe('flaky-suspect');
  });

  it('names a flaky suspect when two seeds of three failed, since one passed', async () => {
    const { ctx } = contextOf({ auto: true });
    const seen = seenWith([
      ['seeds part 1 (seed 1)', 'failed'],
      ['seeds part 1 (seed 2)', 'failed'],
      ['seeds part 1 (seed 3)', 'success'],
    ]);
    const failures = [
      failureOf('seeds part 1 (seed 1)', 'seeds.spec.ts failed'),
      failureOf('seeds part 1 (seed 2)', 'seeds.spec.ts failed'),
    ];
    expect(await rerunReason(depsWith(['seeds.spec.ts']), ctx, seen, failures)).toBe('flaky-suspect');
  });

  it('names no reason when every seed of a half failed and server-test of the same half with them', async () => {
    const { ctx } = contextOf({ auto: true });
    const seen = seenWith([
      ['server-test part 1', 'failed'],
      ['seeds part 1 (seed 1)', 'failed'],
      ['seeds part 1 (seed 2)', 'failed'],
      ['seeds part 1 (seed 3)', 'failed'],
    ]);
    const failures = seen[0].jobs.map((entry) => failureOf(entry.name, 'src/other.spec.ts failed'));
    expect(await rerunReason(depsWith(['code.ts']), ctx, seen, failures)).toBeNull();
  });

  it('names a flaky suspect when server-test of one half failed alone and its log names no changed file', async () => {
    const { ctx } = contextOf({ auto: true });
    const seen = seenWith([
      ['server-test part 1', 'failed'],
      ['server-test part 2', 'success'],
      ['seeds part 1 (seed 1)', 'success'],
    ]);
    const failures = [failureOf('server-test part 1', 'src/other.spec.ts failed')];
    expect(await rerunReason(depsWith(['code.ts']), ctx, seen, failures)).toBe('flaky-suspect');
  });

  it('names no reason when one seed failed and lint failed on a changed file', async () => {
    const { ctx } = contextOf({ auto: true });
    const seen = seenWith([
      ['seeds part 1 (seed 1)', 'failed'],
      ['seeds part 1 (seed 2)', 'success'],
      ['lint', 'failed'],
    ]);
    const failures = [
      failureOf('seeds part 1 (seed 1)', 'seeds.spec.ts failed'),
      failureOf('lint', 'src/code.ts:3:1 error: unused variable'),
    ];
    expect(await rerunReason(depsWith(['src/code.ts']), ctx, seen, failures)).toBeNull();
  });

  it('names a flaky suspect when one seed failed and a job with no matrix failed with a log that names no changed file', async () => {
    const { ctx } = contextOf({ auto: true });
    const seen = seenWith([
      ['seeds part 1 (seed 1)', 'failed'],
      ['seeds part 1 (seed 2)', 'success'],
      ['lint', 'failed'],
    ]);
    const failures = [
      failureOf('seeds part 1 (seed 1)', 'seeds.spec.ts failed'),
      failureOf('lint', 'src/other.ts:3:1 error: unused variable'),
    ];
    expect(await rerunReason(depsWith(['src/code.ts']), ctx, seen, failures)).toBe('flaky-suspect');
  });

  it.each(['canceled', 'skipped', 'manual', 'running'] as const)(
    'does not take a %s job of the matrix for a pass',
    async (status) => {
      const { ctx } = contextOf({ auto: true });
      const seen = seenWith([
        ['seeds part 1 (seed 1)', 'failed'],
        ['seeds part 1 (seed 2)', status],
        ['seeds part 1 (seed 3)', status],
      ]);
      const failures = [failureOf('seeds part 1 (seed 1)', 'src/other.spec.ts failed')];
      expect(await rerunReason(depsWith(['code.ts']), ctx, seen, failures)).toBeNull();
    },
  );

  it('names no reason for an automatic visit or a machine start when every job of a matrix failed, and resumes a person or planner', async () => {
    const seen = seenWith([
      ['seeds part 1 (seed 1)', 'failed'],
      ['seeds part 1 (seed 2)', 'failed'],
      ['seeds part 1 (seed 3)', 'failed'],
    ]);
    const failures = seen[0].jobs.map((entry) => failureOf(entry.name, 'src/other.spec.ts failed'));
    const deps = depsWith(['code.ts']);
    expect(await rerunReason(deps, contextOf({ auto: true }).ctx, seen, failures)).toBeNull();
    expect(await rerunReason(deps, contextOf({ startBy: 'machine' }).ctx, seen, failures)).toBeNull();
    expect(await rerunReason(deps, contextOf({ auto: false }).ctx, seen, failures)).toBe('resume');
    expect(await rerunReason(deps, contextOf({ startBy: 'planner', level: 0 }).ctx, seen, failures)).toBe('resume');
  });

  it('names no reason when only app checks failed', async () => {
    const { ctx } = contextOf({ auto: false });
    const check = { ...failureOf('CodeQL / scan', 'alert'), check: true as const };
    expect(await rerunReason(depsWith(null), ctx, single, [check])).toBeNull();
  });
});

describe('rerunFailedOnce', () => {
  it('writes the failed log and runs the failed jobs of the run once, with the same values', async () => {
    const { ctx, writes } = contextOf({ auto: false });
    const { host, reruns } = hostWith();
    const failures = [failureOf('unit', 'unit.test.ts failed')];
    expect(await rerunFailedOnce(depsWith(null), ctx, single, host, failures, 'resume')).toEqual(STARTED);
    expect(reruns).toEqual([{ project: 'group/demo', id: 9 }]);
    expect(writes[0]).toContain('result: fail');
    expect(writes[0]).toContain('pipeline: 9');
  });

  it('asks only the run that holds a failed job, not a canceled run of another project', async () => {
    const { ctx } = contextOf({ auto: false });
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
    expect(await rerunFailedOnce(depsWith(null), ctx, [...single, canceled], host, failures, 'resume')).toEqual(
      STARTED,
    );
    expect(reruns).toEqual([{ project: 'group/demo', id: 9 }]);
  });

  it('is refused when the host refuses the re-run, and when a log is unreadable', async () => {
    const refused = contextOf({ auto: false });
    const { host } = hostWith(new Error('the run is locked'));
    expect(
      await rerunFailedOnce(depsWith(null), refused.ctx, single, host, [failureOf('unit', 'x')], 'resume'),
    ).toBeNull();
    expect(refused.writes).toEqual([]);
    const unreadable = contextOf({ auto: false });
    const { host: idle, reruns } = hostWith();
    const lost = { ...failureOf('unit', ''), unavailable: 'no log' };
    expect(await rerunFailedOnce(depsWith(null), unreadable.ctx, single, idle, [lost], 'resume')).toBeNull();
    expect(reruns).toEqual([]);
  });

  it('lets a host outage through as the outage wait, and writes no log so the next visit asks again', async () => {
    const { ctx, writes } = contextOf({ auto: false });
    const outage = new HostUnavailable('gitlab.example', 'HTTP 503', new Date().toISOString());
    const { host } = hostWith(outage);
    await expect(
      rerunFailedOnce(depsWith(null), ctx, single, host, [failureOf('unit', 'x')], 'resume'),
    ).rejects.toThrow(outage);
    expect(writes).toEqual([]);
  });
});
