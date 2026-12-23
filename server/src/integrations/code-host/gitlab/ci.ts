import { FetchFailed, SwarmloopError } from '../../../core/errors/swarmloop-error';
import { newestPerWorkflow, snapshotOf } from '../calls/check-status';
import { asJob, jobCheck, jobScopes, pipelineStatus, statusCheck, type GitlabJob, type GitlabStatus } from './checks';
import { GitlabMergeRequests } from './merge-requests';
import type { PipelineCheck, PipelineRef, PipelineRun, PipelineSnapshot } from '../code-host';

interface GitlabPipeline {
  id?: number;
  sha?: string;
  status?: string;
  /** Set by GitLab only on a finished pipeline. */
  finished_at?: string | null;
  web_url?: string;
  source?: string;
  tag?: boolean;
  failure_reason?: string;
  yaml_errors?: string;
}

/** The sources of a pipeline that is no run of the branch: a schedule's pipeline is shown, never counted. */
const UNCOUNTED_SOURCES = ['schedule'];

/** The detail statuses GitLab stamps a finished_at on. */
const FINISHED = ['success', 'failed', 'canceled'];

/** The detail statuses of a pipeline that has not started. */
const QUEUED = ['pending', 'created', 'waiting_for_resource'];

/** The CI of a GitLab project: its pipelines, jobs and commit statuses. */
export abstract class GitlabCi extends GitlabMergeRequests {
  protected readonly ciAccess = 'read_api scope and at least the Reporter role';

  /** True when the project's CI is on and its default branch has a CI configuration, read through the API. */
  async ciEnabled(project: string): Promise<boolean> {
    try {
      const { root: base, headers } = this.credentials();
      const url = `${base}/api/v4/projects/${encodeURIComponent(project)}`;
      const body = (await this.readCiJson(project, url, headers, 'gitlab pipeline failed')) as {
        builds_access_level?: string;
        default_branch?: string;
        ci_config_path?: string | null;
      } | null;
      if (!body?.builds_access_level) {
        throw this.ciRefused('the project answer has no builds_access_level', project);
      }
      if (body.builds_access_level === 'disabled') return false;
      if (!body.default_branch) {
        throw this.ciRefused('the project answer has no default_branch', project);
      }
      const path = body.ci_config_path || '.gitlab-ci.yml';
      // A configuration in another project or at a url is not a file of this repository.
      if (path.includes('@') || /^https?:\/\//.test(path)) return true;
      const file = `${url}/repository/files/${encodeURIComponent(path)}?ref=${encodeURIComponent(body.default_branch)}`;
      const response = await this.hostRequest(file, headers);
      if (response.status === 403) throw this.ciRefused('HTTP 403', project);
      if (response.status === 404) return false;
      this.assertStatus(response, 'gitlab pipeline failed');
      return true;
    } catch (error) {
      this.rethrow(error);
    }
  }

  async readBranchHasPipeline(ref: PipelineRef): Promise<{ found: boolean }> {
    try {
      const { root: base, headers } = this.credentials();
      const listed = await this.readCiJson(
        ref.project,
        `${base}/api/v4/projects/${encodeURIComponent(ref.project)}/pipelines?ref=${encodeURIComponent(ref.ref)}&per_page=20`,
        headers,
        'gitlab pipeline failed',
      );
      return { found: pipelinesOf(listed, '').some(countsAsRun) };
    } catch (error) {
      this.rethrow(error);
    }
  }

  async readBranchPipeline(ref: PipelineRef, jobs = true): Promise<{ snapshot: PipelineSnapshot | null }> {
    try {
      const { root: base, headers } = this.credentials();
      const project = encodeURIComponent(ref.project);
      const newest = await this.readCiJson(
        ref.project,
        `${base}/api/v4/projects/${project}/pipelines?ref=${encodeURIComponent(ref.ref)}${ref.sha ? `&sha=${encodeURIComponent(ref.sha)}` : ''}&per_page=100&order_by=id&sort=desc`,
        headers,
        'gitlab pipeline failed',
      );
      const pipelines = pipelinesOf(newest, ref.sha ?? '');
      const sha = ref.sha || pipelines[0]?.sha;
      const runs: PipelineRun[] = [];
      const checks: PipelineCheck[] = [];
      const jobIds = new Set<number>();
      for (const pipeline of pipelines) {
        const id = pipeline.id;
        const detail = (await this.readJson(
          `${base}/api/v4/projects/${project}/pipelines/${id}`,
          headers,
          undefined,
          'gitlab pipeline failed',
        )) as GitlabPipeline;
        const { jobs: rows, bridges } = await this.readCurrentRows(
          `${base}/api/v4/projects/${project}/pipelines/${id}`,
          headers,
        );
        rows.forEach((row) => jobIds.add(row.id ?? 0));
        const own = rows.filter((row) => row.retried !== true).map(jobCheck);
        if (detail.tag === true || !countsAsRun(pipeline)) {
          // A tag's or a schedule's pipeline is shown with the checks but is no run of the branch.
          checks.push(...own.map((check) => ({ ...check, workflow: false, counts: false })));
          continue;
        }
        checks.push(...own);
        const raw = detailBeforeAttempt(detail, [...rows, ...bridges]) ? 'running' : (detail.status ?? '');
        const scopes = jobScopes(raw);
        const listed = scopes && (jobs || scopes.includes('failed')) ? rows.flatMap((row) => asJob(row) ?? []) : [];
        runs.push({
          id: id as number,
          status: pipelineStatus(raw),
          url: detail.web_url ?? '',
          attempt: highestId(rows, bridges),
          ...(pipelineStatus(raw) === 'running' ? { total: rows.length, queued: QUEUED.includes(raw) } : {}),
          jobs: listed.filter(
            (job, at) => scopes?.includes(job.status) && listed.findIndex((j) => j.id === job.id) === at,
          ),
        });
      }
      if (sha) {
        const statuses = (await this.allPages(
          `${base}/api/v4/projects/${project}/repository/commits/${encodeURIComponent(sha)}/statuses`,
          headers,
        )) as GitlabStatus[];
        checks.push(...statuses.filter((row) => !jobIds.has(row.id ?? 0)).map((row) => statusCheck(row, ref.ref)));
      }
      return { snapshot: snapshotOf(runs, checks) };
    } catch (error) {
      this.rethrow(error);
    }
  }

  async cancelPipeline(project: string, id: number): Promise<void> {
    try {
      const { root: base, headers } = this.credentials();
      const url = `${base}/api/v4/projects/${encodeURIComponent(project)}/pipelines/${id}/cancel`;
      const response = await this.hostRequest(url, headers, { method: 'POST' });
      this.assertStatus(response, 'gitlab pipeline failed');
    } catch (error) {
      this.rethrow(error);
    }
  }

  /** A retry creates its jobs and bridges with ids above every one the pipeline has, so the highest current id of both names the attempt. */
  async rerunFailedJobs(project: string, id: number): Promise<{ attempt: number }> {
    try {
      const { root: base, headers } = this.credentials();
      const url = `${base}/api/v4/projects/${encodeURIComponent(project)}/pipelines/${id}`;
      const { jobs, bridges } = await this.readCurrentRows(url, headers);
      const response = await this.hostRequest(`${url}/retry`, headers, { method: 'POST' });
      this.assertStatus(response, 'gitlab pipeline failed');
      return { attempt: highestId(jobs, bridges) + 1 };
    } catch (error) {
      this.rethrow(error);
    }
  }

  async readRunNotes(project: string, id: number): Promise<{ notes: string }> {
    try {
      const { root: base, headers } = this.credentials();
      const url = `${base}/api/v4/projects/${encodeURIComponent(project)}/pipelines/${id}`;
      const detail = (await this.readJson(url, headers, undefined, 'gitlab pipeline failed')) as GitlabPipeline;
      const notes = [detail.failure_reason, detail.yaml_errors].filter(Boolean).join(' ');
      return { notes };
    } catch (error) {
      this.rethrow(error);
    }
  }

  private parseJson(body: Buffer): unknown {
    try {
      return JSON.parse(body.toString('utf8')) as unknown;
    } catch {
      throw new FetchFailed('gitlab pipeline failed');
    }
  }

  /** The current jobs of a pipeline and its bridges (trigger jobs, which GitLab lists apart), kept apart. */
  private async readCurrentRows(
    pipelineUrl: string,
    headers: Record<string, string>,
  ): Promise<{ jobs: GitlabJob[]; bridges: GitlabJob[] }> {
    const jobs = (await this.allPages(`${pipelineUrl}/jobs?include_retried=false`, headers)) as GitlabJob[];
    const bridges = (await this.allPages(`${pipelineUrl}/bridges`, headers)) as GitlabJob[];
    return { jobs, bridges };
  }

  /** Every row of a list, following the pages GitLab announces. */
  protected async allPages(url: string, headers: Record<string, string>): Promise<unknown[]> {
    const rows: unknown[] = [];
    for (let page = 1; page <= 10; page += 1) {
      const joiner = url.includes('?') ? '&' : '?';
      const response = await this.hostRequest(`${url}${joiner}per_page=100&page=${page}`, headers);
      this.assertStatus(response, 'gitlab pipeline failed');
      const body = this.parseJson(response.body);
      if (!Array.isArray(body)) {
        throw new FetchFailed('gitlab pipeline failed');
      }
      rows.push(...(body as unknown[]));
      if (!response.headers.get('x-next-page')) {
        return rows;
      }
    }
    throw new FetchFailed('gitlab pipeline failed');
  }
}

/** The highest id among the current jobs and bridges of a pipeline; 0 when it has none. */
function highestId(jobs: GitlabJob[], bridges: GitlabJob[]): number {
  return Math.max(0, ...[...jobs, ...bridges].map((row) => row.id ?? 0));
}

/**
 * True when a detail that shows a finished status finished before its newest current job or bridge was created.
 * Such a detail is from before the attempt: a retry landed between the detail and the job reads,
 * or GitLab has not yet updated the pipeline status after the retry.
 * Any other status (running, manual, skipped) is current: GitLab keeps the finished_at of an earlier finish on it.
 */
function detailBeforeAttempt(detail: GitlabPipeline, rows: GitlabJob[]): boolean {
  if (!FINISHED.includes(detail.status ?? '')) return false;
  const finished = Date.parse(detail.finished_at ?? '');
  return rows.some((row) => Date.parse(row.created_at ?? '') > finished);
}

function countsAsRun(pipeline: GitlabPipeline): boolean {
  return !UNCOUNTED_SOURCES.includes(pipeline.source ?? '');
}

/** The pipelines of one commit, newest first: those of `sha`, or of the newest pipeline's commit when there is no sha. */
function pipelinesOf(body: unknown, sha: string): GitlabPipeline[] {
  if (!Array.isArray(body)) {
    throw new SwarmloopError('gitlab pipeline failed');
  }
  const rows = (body as (GitlabPipeline | null)[])
    .filter((item): item is GitlabPipeline => Boolean(item?.id))
    .sort((a, b) => (b.id ?? 0) - (a.id ?? 0));
  const head = sha || rows[0]?.sha;
  // A merge-request pipeline and a branch pipeline of one commit are different workflows.
  return newestPerWorkflow(
    rows.filter((item) => !head || item.sha === head),
    (item) => item.source ?? '',
    (item) => item.id ?? 0,
  );
}
