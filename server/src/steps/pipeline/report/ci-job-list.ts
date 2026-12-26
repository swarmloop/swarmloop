import type { PipelineCheck } from '../../../integrations/code-host/code-host';
import type { Seen } from './report';

/** One job of a commit's CI, whatever its status: the name its host's job list gives it, its job id and the check it comes from. */
export interface CiJob {
  name: string;
  status: PipelineCheck['status'];
  jobId: number;
  check: PipelineCheck;
}

/**
 * Every job of the CI the step read, the passed ones too, from `Seen.checks`: a job of a workflow that makes the branch's
 * state. Both code host adapters leave a passed job out of `Seen.jobs`, so this is the one place that sees it.
 */
export function ciJobsOf(item: Seen): CiJob[] {
  return item.checks
    .filter((check) => check.workflow && check.counts)
    .map((check) => ({
      name: check.jobName ?? check.name,
      status: check.status,
      jobId: check.jobId ?? check.id,
      check,
    }));
}
