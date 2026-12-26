import type { PipelineCheck } from '../../../integrations/code-host/code-host';
import { ciJobsOf } from './ci-job-list';
import type { Seen } from './report';

function check(id: number, name: string, overrides: Partial<PipelineCheck> = {}): PipelineCheck {
  return {
    id,
    name,
    app: 'GitHub Actions',
    status: 'success',
    durationMs: 1000,
    url: '',
    summary: '',
    annotations: [],
    workflow: true,
    counts: true,
    ...overrides,
  };
}

function seenOf(checks: PipelineCheck[]): Seen {
  return { project: 'org/web', id: 7, sha: 'aaa', url: '', status: 'success', jobs: [], runs: [], checks };
}

describe('ciJobsOf', () => {
  it('names a passed job by the name and the id its host lists it under', () => {
    const passed = check(5, 'ci / unit', { jobName: 'unit', jobId: 105 });
    expect(ciJobsOf(seenOf([passed]))).toEqual([{ name: 'unit', status: 'success', jobId: 105, check: passed }]);
  });

  it('falls back to the check name and id when the adapter gives no job name or job id', () => {
    const job = check(6, 'unit (1)', { status: 'failed' });
    expect(ciJobsOf(seenOf([job]))).toEqual([{ name: 'unit (1)', status: 'failed', jobId: 6, check: job }]);
  });

  it('leaves out an app check, an uncounted check and a commit status that is no workflow job', () => {
    const jobs = ciJobsOf(
      seenOf([
        check(1, 'Code scanning', { workflow: false }),
        check(2, 'nightly', { counts: false }),
        check(3, 'ci / unit'),
      ]),
    );
    expect(jobs.map((job) => job.name)).toEqual(['ci / unit']);
  });

  it('lists a job of every status with its status', () => {
    const statuses = ['success', 'failed', 'canceled', 'skipped', 'manual', 'running'] as const;
    const jobs = ciJobsOf(seenOf(statuses.map((status, index) => check(index, `job ${status}`, { status }))));
    expect(jobs.map((job) => job.status)).toEqual([...statuses]);
  });
});
