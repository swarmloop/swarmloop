import { type AppConfig, type SwarmloopEnv } from '../../../config/env/env';
import type { CiJobRepository } from '../../../history/checks-figures/ci-job.repository';
import type { EventRepository } from '../../../history/documents/event.repository';
import type { VisitRepository } from '../../../history/visits/visit.repository';
import { root } from '../../../history/files/run-paths';
import type { EnvironmentService } from '../../../environment/environment.service';
import type { OpenedStep } from '../../step-run';
import type { CodeHost } from '../../../integrations/code-host/code-host';
import type { StepContext } from '../../step-core';
import type { StepResult } from '../../contract/step-contract';
import { ARTIFACTS } from '../../contract/artifacts';
import { failedNames, readFailures } from '../ci/host';
import { pipelineReturn } from '../ci/only';
import { REASON } from '../../../contract/states/run-state';
import { ciJobsRun, keepCiJobs } from './ci-jobs';
import { stopEnd, finish } from './result';
import { noteSkippedByPaths } from '../ci/skipped';
import { defaultBranchTests, type DefaultBranchDeps } from './default-branch-tests';
import { saveFailureTraces } from './job-trace-log';
import { failedJobsWords, failureIssues, renderFail, renderUnreadable } from './failure-report';
import type { Failure, Seen } from './report';

export interface RedDeps {
  environments: EnvironmentService;
  events: EventRepository;
  visits: VisitRepository;
  ciJobs: CiJobRepository;
  config: AppConfig;
  defaultBranch: DefaultBranchDeps;
}

/** What a red pipeline is told: its note, whether its logs are read, whether this visit re-ran the failed jobs, and the failures read already. */
interface RedOptions {
  note?: string;
  traces?: boolean;
  rerun?: boolean;
  failures?: Failure[];
}

export async function red(
  deps: RedDeps,
  ctx: StepContext,
  env: SwarmloopEnv,
  seen: Seen[],
  host: CodeHost,
  options: RedOptions = {},
): Promise<StepResult> {
  const { opened } = ctx;
  const { note = '', traces = true, rerun = false } = options;
  const changes = { root: deps.defaultBranch.root, origins: { originOf: deps.defaultBranch.originOf } };
  await keepCiJobs(deps.ciJobs, ciJobsRun(changes, ctx), seen);
  // A run swarmloop canceled itself (it comes with a note) has canceled jobs that are its failure; otherwise only failed jobs are.
  const counted = note ? ['failed', 'canceled', 'timed_out'] : ['failed'];
  const failures = options.failures ?? (traces ? await readFailures(seen, host, counted) : []);
  const unreadable = renderUnreadable(failures);
  if (unreadable) {
    return stopEnd(report(opened, 'pipeline log unavailable', unreadable), REASON.ciLogUnavailable, unreadable);
  }
  saveFailureTraces(root(deps.config), opened.run.key, opened.run.activeAttempt ?? '', failures);
  const rebased = note ? null : await defaultBranchTests(deps.defaultBranch, ctx, failures);
  if (rebased) {
    return rebased;
  }
  await noteSkippedByPaths(deps.environments, opened.run.key, failures);
  const body = traces ? renderFail(failures, seen, note) : `${note.trim()}\n`;
  // A visit that re-ran the failed jobs wrote this log itself, so it is not the same failure as an earlier one.
  if (ctx.options.auto && !rerun && (await sameFailure(ctx, seen))) {
    const jobs = failedJobsWords(failedNames(seen, counted));
    const head = `pipeline already failed for this commit${jobs ? `: ${jobs}` : ''}`;
    return finish('failed', report(opened, head, body), 'failed', body);
  }
  if (opened.run.attemptsPipeline >= env.MAX_PIPELINE_RETURNS) {
    const text = report(opened, 'pipeline return limit reached', body);
    return stopEnd(text, REASON.loopLimit, body);
  }
  opened.run.attemptsPipeline += 1;
  const { reason, detail } = await pipelineReturn(
    failures,
    seen,
    ctx,
    deps.visits,
    root(deps.config),
    deps.defaultBranch,
  );
  await deps.events.recordLoop(opened.run, 'pipeline', opened.run.attemptsPipeline, reason, detail);
  const issues = failureIssues(failures, body);
  return finish('waiting', report(opened, 'pipeline failed', body), 'waiting', body, issues);
}

async function sameFailure(ctx: StepContext, seen: Seen[]): Promise<boolean> {
  const previous = (await ctx.reread(ARTIFACTS.pipelineLog)) ?? '';
  const lines = new Set(previous.split('\n').map((line) => line.trim()));
  if (!lines.has('result: fail')) {
    return false;
  }
  const failed = seen.filter((item) => item.status === 'failed' || item.status === 'canceled');
  return failed.length > 0 && failed.every((item) => item.id !== null && lines.has(`pipeline: ${item.id}`));
}

export function report(opened: OpenedStep, text: string, body = ''): string {
  const head = `${opened.startedAt} ${text}`;
  return body ? `${head}\n${body.trimEnd()}` : head;
}
