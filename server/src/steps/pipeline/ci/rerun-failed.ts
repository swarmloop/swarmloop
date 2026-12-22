import type { CodeHost } from '../../../integrations/code-host/code-host';
import type { StepContext } from '../../step-core';
import { ARTIFACTS } from '../../contract/artifacts';
import { rerunJobs } from '../../shared/ci-outage/rerun-jobs';
import { testPaths } from '../report/default-branch-tests';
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

/** Each visit runs its failed jobs at most once: the guard is the visit's context. */
const RERUN_VISITS = new WeakSet<StepContext>();

/** A matrix job's name without its parts in brackets or parentheses: `unit (1)` and `unit (2)` are both `unit`. */
function matrixName(name: string): string {
  return name.replace(/\s*(\([^)]*\)|\[[^\]]*\])/g, '').trim();
}

/** A different job of the same project's pipeline that passed, with the same matrix name as the failed one. */
function hasPassedSibling(seen: Seen[], failure: Failure): boolean {
  const entry = seen.find((item) => item.project === failure.project);
  return (entry?.jobs ?? []).some(
    (job) => job.status === 'success' && job.name !== failure.name && matrixName(job.name) === matrixName(failure.name),
  );
}

/** A log path and a changed file are the same file when one is the other, or ends with `/` and the other. */
function isSameFile(changed: string, path: string): boolean {
  return changed === path || changed.endsWith(`/${path}`) || path.endsWith(`/${changed}`);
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

/** True when no test file the failed job names is a file of `changed`. An empty list of names counts as outside the change; an unknown list never does. */
function namesOutsideChange(changed: string[] | null, failure: Failure): boolean {
  return changed !== null && testPaths(failure.trace).every((path) => !changed.some((file) => isSameFile(file, path)));
}

/**
 * Why the failed jobs run once more, or null when they do not. A resumed run always does. An automatic visit does when a
 * failed job has a passed sibling of its matrix, or when its log names no file the run changed. An unknown list of changed
 * files never counts as outside the change.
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
  if (!ctx.options.auto) {
    return 'resume';
  }
  if (jobs.some((job) => hasPassedSibling(seen, job))) {
    return 'flaky-suspect';
  }
  const changed = await changedByProject(deps, ctx, seen, jobs);
  return jobs.some((job) => namesOutsideChange(changed.get(job.project) ?? null, job)) ? 'flaky-suspect' : null;
}

/**
 * Writes the failed log as a return does, then asks the host to run the failed jobs of the runs again, with no pause.
 * Returns true when the host accepted the re-run. False when it cannot be asked: a log is unreadable, or a host refused.
 * An outage of the host propagates as the outage wait. A second call in the same visit returns false.
 */
export async function rerunFailedOnce(
  deps: RerunDeps,
  ctx: StepContext,
  seen: Seen[],
  host: CodeHost,
  failures: Failure[],
  why: RerunWhy,
): Promise<boolean> {
  if (RERUN_VISITS.has(ctx)) {
    return false;
  }
  RERUN_VISITS.add(ctx);
  const jobs = failures.filter((failure) => !failure.check);
  if (jobs.length === 0 || failures.some((failure) => failure.unavailable !== undefined)) {
    return false;
  }
  // Only the runs that hold a counted failed job are asked: a canceled run with no failed job has nothing to run again.
  const runs = finishedRuns(seen).filter((run) =>
    jobs.some((failure) => failure.project === run.project && failure.pipelineId === run.id),
  );
  const refused = await ctx.activity(
    'Run the failed CI jobs once more',
    async () => {
      const { run } = ctx.opened;
      saveFailureTraces(deps.root, run.key, run.activeAttempt ?? '', failures);
      await ctx.write(ARTIFACTS.pipelineLog, renderFail(failures, seen));
      return rerunJobs(host, runs);
    },
    (errors) => (errors.length === 0 ? `asked the host to run them again (${why})` : 'the host refused the re-run'),
  );
  return refused.length === 0;
}
