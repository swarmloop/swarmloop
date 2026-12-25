import { DataSource } from 'typeorm';
import { RunEntity } from '../entities';
import { repositoryDatabase } from '../repository.spec-helpers';
import { ChecksBaselineRepository } from './checks-baseline.repository';
import { ChecksReportRepository } from './checks-report.repository';
import { CiJobRepository } from './ci-job.repository';
import type { CiJobEntity } from './ci-job.entity';
import type { ChecksReportEntity } from './checks-report.entity';

const AT = '2026-12-20T10:00:00.000Z';

function job(runId: number, jobId: number, result: string): Omit<CiJobEntity, 'id'> {
  return {
    runId,
    repository: 'web',
    project: 'org/web',
    sha: 'abc',
    pipelineId: 7,
    attempt: null,
    jobId,
    name: 'test',
    result,
    durationMs: 1000,
    queuedMs: null,
    startedAt: null,
    endedAt: null,
    steps: null,
    createdAt: AT,
  };
}

function report(repository: string, eventKey: string, createdAt: string, body = '{}'): Omit<ChecksReportEntity, 'id'> {
  return { backlogId: 1, repository, eventKey, report: body, createdAt };
}

describe('the checks figures repositories', () => {
  it('keeps a CI job once per run, project and job id and keeps the first one', async () => {
    const db = await repositoryDatabase();
    try {
      const data = db.app.get(DataSource);
      const run = await data.getRepository(RunEntity).save({
        key: 'jobs',
        status: 'running',
        currentStep: 'pipeline',
        runtime: 'claude',
        codeHost: '',
        createdAt: AT,
        updatedAt: AT,
      } as Partial<RunEntity> as RunEntity);
      const jobs = db.app.get(CiJobRepository);
      await jobs.keep([]);
      await jobs.keep([job(run.id, 1, 'success'), job(run.id, 1, 'failed')]);
      await jobs.keep([job(run.id, 1, 'canceled'), job(run.id, 2, 'failed')]);
      const rows: Array<{ job_id: string; result: string }> = await data.query(
        'SELECT job_id, result FROM ci_jobs ORDER BY job_id',
      );
      expect(rows.map((row) => [Number(row.job_id), row.result])).toEqual([
        [1, 'success'],
        [2, 'failed'],
      ]);
    } finally {
      await db.close();
    }
  });

  it('stores a report once per event key and reads the first one back', async () => {
    const db = await repositoryDatabase();
    try {
      const reports = db.app.get(ChecksReportRepository);
      expect(await reports.store(report('web', 'checks-report:web:milestone:1', AT, '{"first":true}'))).toBe(true);
      expect(await reports.store(report('web', 'checks-report:web:milestone:1', AT, '{"second":true}'))).toBe(false);
      expect((await reports.byKey(1, 'checks-report:web:milestone:1'))?.report).toBe('{"first":true}');
      expect(await reports.byKey(1, 'checks-report:web:milestone:2')).toBeNull();
    } finally {
      await db.close();
    }
  });

  it('reads the newest report of the repository before a time', async () => {
    const db = await repositoryDatabase();
    try {
      const reports = db.app.get(ChecksReportRepository);
      await reports.store(report('web', 'old', '2026-12-01T00:00:00.000Z'));
      await reports.store(report('web', 'newer', '2026-12-10T00:00:00.000Z'));
      await reports.store(report('web', 'later', '2026-12-30T00:00:00.000Z'));
      await reports.store(report('api', 'other', '2026-12-15T00:00:00.000Z'));
      expect((await reports.latestBefore(1, 'web', '2026-12-20T00:00:00.000Z'))?.eventKey).toBe('newer');
      expect(await reports.latestBefore(1, 'web', '2026-12-01T00:00:00.000Z')).toBeNull();
      expect(await reports.latestBefore(2, 'web', '2026-12-20T00:00:00.000Z')).toBeNull();
    } finally {
      await db.close();
    }
  });

  it('saves a baseline once per backlog and repository and replaces it on a second save', async () => {
    const db = await repositoryDatabase();
    try {
      const baselines = db.app.get(ChecksBaselineRepository);
      expect(await baselines.read(1, 'web')).toBeNull();
      await baselines.save({
        backlogId: 1,
        repository: 'web',
        lowestMs: 60000,
        sinceTask: 'tune-1',
        lastRunKey: 'run-a',
        slowerKey: null,
        updatedAt: AT,
      });
      expect(await baselines.read(1, 'web')).toMatchObject({
        lowestMs: 60000,
        sinceTask: 'tune-1',
        lastRunKey: 'run-a',
        slowerKey: null,
      });
      await baselines.save({
        backlogId: 1,
        repository: 'web',
        lowestMs: 50000,
        sinceTask: 'tune-1',
        lastRunKey: 'run-b',
        slowerKey: 'run-c',
        updatedAt: AT,
      });
      expect(await baselines.read(1, 'web')).toMatchObject({
        lowestMs: 50000,
        lastRunKey: 'run-b',
        slowerKey: 'run-c',
      });
      const rows: unknown[] = await db.app.get(DataSource).query('SELECT id FROM checks_baselines');
      expect(rows).toHaveLength(1);
    } finally {
      await db.close();
    }
  });

  it('takes handled runs off the list of runs the pass has not looked at, and nothing for none', async () => {
    const db = await repositoryDatabase();
    try {
      const data = db.app.get(DataSource);
      const baselines = db.app.get(ChecksBaselineRepository);
      for (const id of [1, 2, 3]) {
        await data.query('INSERT INTO checks_pending_runs (run_id, created_at) VALUES ($1, $2)', [id, AT]);
      }
      await baselines.dropPending([]);
      await baselines.dropPending([1, 3]);
      const left = await data.query<{ run_id: string }[]>('SELECT run_id FROM checks_pending_runs');
      expect(left.map((row) => Number(row.run_id))).toEqual([2]);
    } finally {
      await db.close();
    }
  });
});
