import type { PipelineCheck, PipelineJob } from '../code-host';

export interface GitlabJob {
  id?: number;
  name?: string;
  stage?: string;
  status?: string;
  allow_failure?: boolean;
  failure_reason?: string;
  retried?: boolean;
  created_at?: string;
  duration?: number | null;
  queued_duration?: number | null;
  started_at?: string | null;
  finished_at?: string | null;
  web_url?: string;
}

/** A commit status that an external app posted (`description` is its text). */
export interface GitlabStatus extends GitlabJob {
  description?: string | null;
  ref?: string;
  target_url?: string | null;
  author?: { name?: string };
}

/** The status of a pipeline, reduced to the statuses the step knows. Anything not final is running. */
export function pipelineStatus(raw: string | undefined): string {
  if (raw === 'success' || raw === 'failed' || raw === 'skipped' || raw === 'manual') {
    return raw;
  }
  return raw === 'canceled' || raw === 'cancelled' ? 'canceled' : 'running';
}

export function jobScopes(status: string): string[] | null {
  if (status === 'success') {
    return ['failed'];
  }
  if (status === 'failed' || status === 'canceled') {
    return ['failed', 'canceled', 'created', 'pending', 'waiting_for_resource'];
  }
  if (status === 'skipped' || status === 'manual' || status === '') {
    return null;
  }
  return ['running', 'pending'];
}

/** The reasons of a failed job that lie on the host's side: its runner, its API or its scheduler, never the job's script. */
const HOST_FAILURES = [
  'runner_system_failure',
  'api_failure',
  'stuck_or_timeout_failure',
  'scheduler_failure',
  'data_integrity_failure',
  'runner_unsupported',
];

export function asJob(row: unknown): PipelineJob | null {
  const job = row as GitlabJob | null;
  if (!job?.id || job.retried === true) {
    return null;
  }
  const canceled = job.status === 'canceled' || job.status === 'cancelled';
  const status = canceled ? 'canceled' : (job.status ?? 'failed');
  if (status === 'success' || status === 'skipped' || status === 'manual') {
    return null;
  }
  return {
    id: job.id,
    name: job.name ?? String(job.id),
    stage: job.stage ?? '',
    status,
    allowFailure: canceled ? false : job.allow_failure === true,
    ...(status === 'failed' && job.failure_reason
      ? { failedBeforeSteps: HOST_FAILURES.includes(job.failure_reason) }
      : {}),
  };
}

const FINAL: Record<string, PipelineCheck['status']> = {
  success: 'success',
  canceled: 'canceled',
  cancelled: 'canceled',
  skipped: 'skipped',
};

/** Green is success, skipped, a manual job nobody needs, or a failure the job allows. */
function checkState(row: GitlabJob): PipelineCheck['status'] {
  const allowed = row.allow_failure === true;
  if (row.status === 'failed') {
    return allowed ? 'success' : 'failed';
  }
  if (row.status === 'manual') {
    return allowed ? 'skipped' : 'manual';
  }
  return FINAL[row.status ?? ''] ?? 'running';
}

/** What a job row says of its own run: the job id, the wait for a runner and when it started and ended. GitLab lists no steps. */
function jobTiming(row: GitlabJob): Partial<PipelineCheck> {
  return {
    ...(row.id ? { jobId: row.id } : {}),
    ...(typeof row.queued_duration === 'number' ? { queuedMs: Math.round(row.queued_duration * 1000) } : {}),
    ...(row.started_at ? { startedAt: row.started_at } : {}),
    ...(row.finished_at ? { endedAt: row.finished_at } : {}),
  };
}

export function jobCheck(row: GitlabJob): PipelineCheck {
  return {
    id: row.id ?? 0,
    name: row.name ?? String(row.id),
    app: 'GitLab CI',
    status: checkState(row),
    durationMs: Math.round((row.duration ?? 0) * 1000),
    url: row.web_url ?? '',
    summary: '',
    annotations: [],
    workflow: true,
    counts: true,
    ...jobTiming(row),
  };
}

/** A merge request pipeline's ref, which the pipelines of a branch do not list. */
const MERGE_REQUEST_REF = /^refs\/merge-requests\//;

/** A status counts when it names no ref, the branch read or one of its merge requests; a status of another ref (a tag) is only shown. */
export function statusCheck(row: GitlabStatus, branch: string): PipelineCheck {
  return {
    ...jobCheck(row),
    app: row.author?.name ?? 'external status',
    url: row.target_url ?? '',
    summary: row.description ?? '',
    workflow: false,
    counts: !row.ref || row.ref === branch || MERGE_REQUEST_REF.test(row.ref),
  };
}
