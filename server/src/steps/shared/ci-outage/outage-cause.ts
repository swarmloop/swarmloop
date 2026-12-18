import type { PipelineCheck, PipelineJob, PipelineRun } from '../../../integrations/code-host/code-host';

/** Why a red CI is red: a failure of the project, jobs that never ran, or only jobs that timed out. */
export type CiCause = 'failed' | 'not-run' | 'timeout';

const NOT_RUN = ['queued', 'pending', 'waiting', 'created', 'waiting_for_resource', 'canceled', 'startup_failure'];

/** Whether a job did not run its own steps: it never started, or the host reports it failed before any step of the project ran. */
export function didNotRun(job: PipelineJob): boolean {
  return NOT_RUN.includes(job.status) || (job.status === 'failed' && job.failedBeforeSteps === true);
}

/** The checks that no workflow ran (code scanning, an external app) and whose status is in `statuses`. */
export function appChecksIn(checks: PipelineCheck[], statuses: string[]): PipelineCheck[] {
  return checks.filter((check) => check.counts && !check.workflow && statuses.includes(check.status));
}

/**
 * Why a finished CI is red. A failed job that failed in a step of the project (or no job to tell) or a failed app check
 * is a project failure; otherwise the CI side is the cause: jobs that never ran or failed before the project's steps, or only timed-out jobs.
 */
export function ciCause(runs: PipelineRun[], checks: PipelineCheck[]): CiCause {
  const jobs = runs.flatMap((run) => run.jobs);
  if (
    jobs.length === 0 ||
    jobs.some((job) => job.status === 'failed' && !didNotRun(job)) ||
    appChecksIn(checks, ['failed']).length > 0
  ) {
    return 'failed';
  }
  return jobs.some(didNotRun) ? 'not-run' : 'timeout';
}
