import { isResume } from '../../../core/errors/pipeline-result';
import type { CodeHost } from '../../../integrations/code-host/code-host';
import type { StepContext } from '../../step-core';
import { ARTIFACTS } from '../../contract/artifacts';
import { rerunJobs, type StartedAttempt } from '../../shared/ci-outage/rerun-jobs';
import { namedChanged } from '../report/changed-files';
import { ciJobsOf } from '../report/ci-job-list';
import { failedJobs } from '../report/failed-jobs';
import { renderFail } from '../report/failure-report';
import { saveFailureTraces } from '../report/job-trace-log';
import type { Failure, Seen } from '../report/report';
import { finishedRuns } from './host';

/** Why a failed CI job runs once more: a person or planner resumed the run, or the failure looks flaky. */
type RerunWhy = 'resume' | 'flaky-suspect';

/** What the re-run needs: the run's root folder, and the files a commit changes against the run's base (null when not known). */
export interface RerunDeps {
  root: string;
  changedFiles: (ctx: StepContext, project: string, sha: string) => Promise<string[] | null>;
}

/** A matrix job's name without its parts in brackets or parentheses: `unit (1)` and `unit (2)` are both `unit`. */
function matrixName(name: string): string {
  return name.replace(/\s*(\([^)]*\)|\[[^\]]*\])/g, '').trim();
}

/**
 * What the failed job's matrix says: the jobs of its project's CI with its matrix name. `passed` when another job of it
 * passed (a canceled, skipped, manual or running one is no pass), `alone` when it is the only job of its name, or is
 * missing from the job list.
 */
function matrixOf(seen: Seen[], failure: Failure): { passed: boolean; alone: boolean } {
  const entry = seen.find((item) => item.project === failure.project);
  const same = (entry ? ciJobsOf(entry) : []).filter((job) => matrixName(job.name) === matrixName(failure.name));
  return {
    passed: same.some((job) => job.status === 'success' && job.name !== failure.name),
    alone: same.length <= 1,
  };
}

/** The changed files of each project of the failed jobs, read once per project; null for a project whose list is not known. */
async function changedByProject(
  deps: RerunDeps,
  ctx: StepContext,
  seen: Seen[],
  jobs: Failure[],
): Promise<Map<string, string[] | null>> {
  const changed = new Map<string, string[] | null>();
  for (const job of jobs) {
    if (!changed.has(job.project)) {
      const sha = seen.find((item) => item.project === job.project)?.sha;
      changed.set(job.project, sha ? await deps.changedFiles(ctx, job.project, sha) : null);
    }
  }
  return changed;
}

/** True when the failed log names no file of `changed`. An unknown list never counts as outside the change. */
function namesOutsideChange(changed: string[] | null, failure: Failure): boolean {
  return changed !== null && namedChanged(changed, failure.trace).length === 0;
}

/**
 * True when the latest failed log already names each failed job with its pipeline: this commit's failed jobs ran once more
 * already. A new commit has a new pipeline id, and other failed jobs are other blocks, so neither matches.
 */
async function alreadyRerun(ctx: StepContext, jobs: Failure[]): Promise<boolean> {
  const log = (await ctx.reread(ARTIFACTS.pipelineLog)) ?? '';
  if (!log.split('\n').some((line) => line.trim() === 'result: fail')) {
    return false;
  }
  const blocks = failedJobs(log);
  return jobs.every((job) =>
    blocks.some(
      (block) =>
        block.project === job.project &&
        block.job === job.name &&
        block.text.split('\n').includes(`pipeline: ${job.pipelineId}`),
    ),
  );
}

/**
 * Why the failed jobs run once more, or null when they do not. A run a person or a planner resumed always does. Any other
 * visit, a machine wake included, runs them once per commit and failed jobs: it does not when the latest failed log already
 * names them. Otherwise it does only when every failed job looks flaky: a job of its matrix passed, or it is the only job
 * of its matrix name and its log names no file the run changed. A failed job whose matrix has other jobs and none that
 * passed does not look flaky, and it returns the run anyway. An unknown list of changed files never counts as outside the
 * change.
 */
export async function rerunReason(
  deps: RerunDeps,
  ctx: StepContext,
  seen: Seen[],
  failures: Failure[],
): Promise<RerunWhy | null> {
  const jobs = failures.filter((failure) => !failure.check);
  if (jobs.length === 0) {
    return null;
  }
  if (isResume(ctx.options)) {
    return 'resume';
  }
  if (await alreadyRerun(ctx, jobs)) {
    return null;
  }
  const matrices = jobs.map((job) => matrixOf(seen, job));
  if (matrices.some((matrix) => !matrix.passed && !matrix.alone)) {
    return null;
  }
  const undecided = jobs.filter((_, index) => !matrices[index].passed);
  const changed = await changedByProject(deps, ctx, seen, undecided);
  return undecided.every((job) => namesOutsideChange(changed.get(job.project) ?? null, job)) ? 'flaky-suspect' : null;
}

/**
 * Asks the host to run the failed jobs of the runs again, with no pause, then writes the failed log as a return does.
 * Returns the attempts the host started. Null when it cannot be asked: a log is unreadable, or a host refused
 * (the return to implement writes the log then). An outage of the host propagates as the outage wait and writes no log, so
 * the restarted visit asks again. The step asks once per visit: its `rerun` flag guards that.
 */
export async function rerunFailedOnce(
  deps: RerunDeps,
  ctx: StepContext,
  seen: Seen[],
  host: CodeHost,
  failures: Failure[],
  why: RerunWhy,
): Promise<StartedAttempt[] | null> {
  const jobs = failures.filter((failure) => !failure.check);
  if (jobs.length === 0 || failures.some((failure) => failure.unavailable !== undefined)) {
    return null;
  }
  // Only the runs that hold a counted failed job are asked: a canceled run with no failed job has nothing to run again.
  const runs = finishedRuns(seen).filter((run) =>
    jobs.some((failure) => failure.project === run.project && failure.pipelineId === run.id),
  );
  const asked = await ctx.activity(
    'Run the failed CI jobs once more',
    async () => {
      const { run } = ctx.opened;
      saveFailureTraces(deps.root, run.key, run.activeAttempt ?? '', failures);
      const result = await rerunJobs(host, runs);
      if (result.refused.length === 0) {
        await ctx.write(ARTIFACTS.pipelineLog, renderFail(failures, seen));
      }
      return result;
    },
    ({ refused }) =>
      refused.length === 0 ? `asked the host to run them again (${why})` : 'the host refused the re-run',
  );
  return asked.refused.length === 0 ? asked.started : null;
}
