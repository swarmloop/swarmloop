import { FetchFailed } from '../../../core/errors/swarmloop-error';
import { snapshotOf } from '../calls/check-status';
import { GithubMergeRequests, repoPath } from './merge-requests';
import {
  asJob,
  checkStatus,
  jobTiming,
  listJobs,
  parentHasChecks,
  readChecks,
  runsOf,
  withJobTiming,
  type GithubRun,
  type JobTiming,
} from './checks';
import type { PipelineJob, PipelineRef, PipelineRun, PipelineSnapshot } from '../code-host';

/** The CI of a GitHub repository: its Actions runs, checks and statuses. */
export abstract class GithubCi extends GithubMergeRequests {
  protected readonly ciAccess = 'Actions, Checks and Commit statuses read access (repo scope for a classic token)';

  /** True when the repository has Actions workflows, or its default branch head carries checks or statuses of another CI. */
  async ciEnabled(project: string): Promise<boolean> {
    try {
      const { root: api, headers } = this.credentials();
      const repo = `${api}/repos/${repoPath(project)}`;
      const failure = 'github pipeline failed';
      const read = (url: string): Promise<unknown> => this.readCiJson(project, url, headers, failure);
      const workflows = (await read(`${repo}/actions/workflows?per_page=1`)) as { total_count?: number } | null;
      if ((workflows?.total_count ?? 0) > 0) return true;
      const head = await this.readDefaultHead(project);
      return (await readChecks(read, repo, head.sha, [])).length > 0;
    } catch (error) {
      this.rethrow(error);
    }
  }

  async readBranchHasPipeline(ref: PipelineRef): Promise<{ found: boolean }> {
    try {
      const { root: api, headers } = this.credentials();
      const repo = `${api}/repos/${repoPath(ref.project)}`;
      const body = await this.readCiJson(
        ref.project,
        `${repo}/actions/runs?branch=${encodeURIComponent(ref.ref)}&per_page=20`,
        headers,
        'github pipeline failed',
      );
      if (runsOf(body, '').length > 0) return { found: true };
      const read = (url: string): Promise<unknown> => this.readJson(url, headers, undefined, 'github pipeline failed');
      return { found: await parentHasChecks(read, repo, ref.sha || ref.ref) };
    } catch (error) {
      this.rethrow(error);
    }
  }

  async readBranchPipeline(ref: PipelineRef, jobs = true): Promise<{ snapshot: PipelineSnapshot | null }> {
    try {
      const { root: api, headers } = this.credentials();
      const project = repoPath(ref.project);
      const body = await this.readCiJson(
        ref.project,
        `${api}/repos/${project}/actions/runs?branch=${encodeURIComponent(ref.ref)}${ref.sha ? `&head_sha=${encodeURIComponent(ref.sha)}` : ''}&per_page=20`,
        headers,
        'github pipeline failed',
      );
      const runs = runsOf(body, ref.sha ?? '');
      const rows: PipelineRun[] = [];
      const timings: JobTiming[] = [];
      for (const run of runs) {
        const status = checkStatus(run);
        const {
          listed,
          total,
          timings: runTimings,
        } = listJobs(status, jobs || run.status === 'queued')
          ? await this.failedJobs(api, headers, project, run.id as number)
          : { listed: [], total: undefined, timings: [] };
        timings.push(...runTimings);
        const named =
          runs.length > 1 ? listed.map((job) => ({ ...job, name: `${run.name ?? 'workflow'} / ${job.name}` })) : listed;
        rows.push({
          id: run.id as number,
          status,
          url: run.html_url ?? '',
          jobs: named,
          ...(run.run_attempt === undefined ? {} : { attempt: run.run_attempt }),
          ...(status === 'running' ? { total, queued: run.status === 'queued' } : {}),
        });
      }
      const read = (url: string): Promise<unknown> => this.readJson(url, headers, undefined, 'github pipeline failed');
      const checks = await readChecks(read, `${api}/repos/${project}`, ref.sha || runs[0]?.head_sha || ref.ref, runs);
      return { snapshot: snapshotOf(rows, withJobTiming(checks, timings)) };
    } catch (error) {
      this.rethrow(error);
    }
  }

  async cancelPipeline(project: string, id: number): Promise<void> {
    try {
      const { root: api, headers } = this.credentials();
      const url = `${api}/repos/${repoPath(project)}/actions/runs/${id}/cancel`;
      const response = await this.hostRequest(url, headers, { method: 'POST' });
      this.assertStatus(response, 'github pipeline failed');
    } catch (error) {
      this.rethrow(error);
    }
  }

  async rerunFailedJobs(project: string, id: number): Promise<{ attempt: number }> {
    try {
      const { root: api, headers } = this.credentials();
      const runUrl = `${api}/repos/${repoPath(project)}/actions/runs/${id}`;
      const run = (await this.readJson(runUrl, headers, undefined, 'github pipeline failed')) as GithubRun;
      const response = await this.hostRequest(`${runUrl}/rerun-failed-jobs`, headers, { method: 'POST' });
      this.assertStatus(response, 'github pipeline failed');
      return { attempt: (run.run_attempt ?? 1) + 1 };
    } catch (error) {
      this.rethrow(error);
    }
  }

  async readRunNotes(project: string, id: number): Promise<{ notes: string }> {
    try {
      const { root: api, headers } = this.credentials();
      const repo = `${api}/repos/${repoPath(project)}`;
      const failure = 'github pipeline failed';
      const run = (await this.readJson(`${repo}/actions/runs/${id}`, headers, undefined, failure)) as GithubRun;
      const suite = (await this.readJson(
        `${repo}/check-suites/${run.check_suite_id}/check-runs`,
        headers,
        undefined,
        failure,
      )) as { check_runs?: { id?: number }[] };
      const notes: string[] = [];
      for (const checkRun of suite.check_runs ?? []) {
        const rows = await this.readJson(`${repo}/check-runs/${checkRun.id}/annotations`, headers, undefined, failure);
        for (const row of Array.isArray(rows) ? (rows as { message?: string }[]) : []) {
          if (row.message) {
            notes.push(row.message);
          }
        }
      }
      return { notes: (notes.length > 0 ? notes.join(' ') : (run.message ?? '')).trim() };
    } catch (error) {
      this.rethrow(error);
    }
  }

  private async failedJobs(
    api: string,
    headers: Record<string, string>,
    project: string,
    runId: number,
  ): Promise<{ listed: PipelineJob[]; total: number; timings: JobTiming[] }> {
    const response = await this.hostRequest(`${api}/repos/${project}/actions/runs/${runId}/jobs?per_page=100`, headers);
    this.assertStatus(response, 'github pipeline failed');
    let body: unknown;
    try {
      body = JSON.parse(response.body.toString('utf8')) as unknown;
    } catch {
      throw new FetchFailed('github pipeline failed');
    }
    const jobs = (body as { jobs?: unknown } | null)?.jobs;
    if (!Array.isArray(jobs)) {
      throw new FetchFailed('github pipeline failed', response.status);
    }
    return {
      listed: jobs.flatMap((row) => asJob(row) ?? []),
      total: jobs.length,
      timings: jobs.flatMap((row) => jobTiming(row) ?? []),
    };
  }
}
