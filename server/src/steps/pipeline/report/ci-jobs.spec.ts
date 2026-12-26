import { DataSource } from 'typeorm';
import { CiJobRepository } from '../../../history/checks-figures/ci-job.repository';
import { RunEntity } from '../../../history/entities';
import { repositoryDatabase } from '../../../history/repository.spec-helpers';
import type { PipelineCheck } from '../../../integrations/code-host/code-host';
import type { StepContext } from '../../step-core';
import { ciJobsRun, keepCiJobs, type CiJobsRun } from './ci-jobs';
import type { Seen } from './report';

const AT = '2026-12-20T10:00:00.000Z';

function check(id: number, name: string, overrides: Partial<PipelineCheck> = {}): PipelineCheck {
  return {
    id,
    name,
    app: 'GitHub Actions',
    status: 'success',
    durationMs: 60000,
    url: '',
    summary: '',
    annotations: [],
    workflow: true,
    counts: true,
    ...overrides,
  };
}

function record(
  project: string,
  id: number | null,
  sha: string,
  checks: PipelineCheck[],
  attempts: (number | undefined)[],
): Seen {
  return {
    project,
    id,
    sha,
    url: '',
    status: 'success',
    jobs: [],
    runs: attempts.map((attempt) => ({ id: id ?? 0, status: 'success', url: '', jobs: [], attempt })),
    checks,
  };
}

interface Row {
  repository: string;
  project: string;
  sha: string;
  pipeline_id: number;
  attempt: number | null;
  job_id: number;
  name: string;
  result: string;
  duration_ms: number;
  queued_ms: number | null;
  started_at: string | null;
  ended_at: string | null;
  steps: string | null;
}

describe('keepCiJobs', () => {
  it('keeps one row per counted finished workflow job, once, and nothing for a project with no repository', async () => {
    const db = await repositoryDatabase();
    try {
      const data = db.app.get(DataSource);
      const saved = await data.getRepository(RunEntity).save({
        key: 'ci-jobs',
        status: 'running',
        currentStep: 'pipeline',
        runtime: 'claude',
        codeHost: '',
        createdAt: AT,
        updatedAt: AT,
      } as Partial<RunEntity> as RunEntity);
      const steps = [
        { name: 'Set up job', ms: 1000, setUp: true, result: 'success' },
        { name: 'Run npm test', ms: 50000, setUp: false, result: 'success' },
      ];
      const timed = check(5, 'ci / unit', {
        jobId: 105,
        queuedMs: 3000,
        startedAt: '2026-12-20T09:00:03.000Z',
        endedAt: '2026-12-20T09:01:03.000Z',
        steps,
      });
      const seen = [
        record(
          'org/web',
          7,
          'aaa',
          [
            timed,
            check(6, 'ci / lint', { status: 'failed', durationMs: 4000 }),
            check(7, 'Code scanning', { workflow: false }),
            check(8, 'nightly', { counts: false }),
            check(9, 'ci / slow', { status: 'running' }),
          ],
          [1, 2, undefined],
        ),
        record('org/web', 8, 'bbb', [check(10, 'docs / build')], [undefined]),
        record('org/web', null, 'ccc', [check(11, 'no pipeline')], []),
        record('org/api', 9, 'ddd', [check(12, 'api / unit')], [1]),
      ];
      const run: CiJobsRun = {
        id: saved.id,
        at: AT,
        repositoryOf: (project) => Promise.resolve(project === 'org/web' ? 'web' : null),
      };
      const jobs = db.app.get(CiJobRepository);
      await keepCiJobs(jobs, run, seen);
      await keepCiJobs(jobs, run, seen);
      const rows: Row[] = await data.query('SELECT * FROM ci_jobs ORDER BY job_id');
      expect(rows.map((row) => [Number(row.job_id), row.name, row.result])).toEqual([
        [6, 'ci / lint', 'failed'],
        [10, 'docs / build', 'success'],
        [105, 'ci / unit', 'success'],
      ]);
      const [lint, docs, unit] = rows;
      expect(unit).toMatchObject({
        repository: 'web',
        project: 'org/web',
        sha: 'aaa',
        pipeline_id: 7,
        attempt: 2,
        duration_ms: 60000,
        queued_ms: 3000,
        started_at: '2026-12-20T09:00:03.000Z',
        ended_at: '2026-12-20T09:01:03.000Z',
      });
      expect(JSON.parse(unit?.steps ?? 'null')).toEqual(steps);
      expect(lint).toMatchObject({ duration_ms: 4000, queued_ms: null, started_at: null, ended_at: null, steps: null });
      expect(docs).toMatchObject({ sha: 'bbb', pipeline_id: 8, attempt: null });
    } finally {
      await db.close();
    }
  });

  it('names a job by the name its host lists it under, which is the check name when the adapter gives no other', async () => {
    const db = await repositoryDatabase();
    try {
      const data = db.app.get(DataSource);
      const saved = await data.getRepository(RunEntity).save({
        key: 'ci-names',
        status: 'running',
        currentStep: 'pipeline',
        runtime: 'claude',
        codeHost: '',
        createdAt: AT,
        updatedAt: AT,
      } as Partial<RunEntity> as RunEntity);
      const run: CiJobsRun = { id: saved.id, at: AT, repositoryOf: () => Promise.resolve('web') };
      await keepCiJobs(db.app.get(CiJobRepository), run, [
        record('org/web', 7, 'aaa', [check(1, 'ci / unit', { jobName: 'unit' })], [1]),
        record('org/api', 8, 'bbb', [check(2, 'ci / unit')], [1, 1]),
      ]);
      const rows: Row[] = await data.query('SELECT * FROM ci_jobs ORDER BY job_id');
      expect(rows.map((row) => row.name)).toEqual(['unit', 'ci / unit']);
    } finally {
      await db.close();
    }
  });
});

describe('ciJobsRun', () => {
  it('reads the repos document once for a project however often its repository is asked', async () => {
    const reread = jest.fn().mockResolvedValue(['web']);
    const originOf = jest.fn().mockResolvedValue('https://github.example/org/web.git');
    const ctx = { opened: { run: { id: 4 } }, clock: { iso: () => AT }, reread } as unknown as StepContext;
    const run = ciJobsRun({ root: '/tmp', origins: { originOf } }, ctx);

    expect(await Promise.all([run.repositoryOf('org/web'), run.repositoryOf('org/web')])).toEqual(['web', 'web']);
    expect(await run.repositoryOf('org/web')).toBe('web');
    expect(reread).toHaveBeenCalledTimes(1);
    expect(await run.repositoryOf('org/api')).toBeNull();
    expect(reread).toHaveBeenCalledTimes(2);
  });
});
