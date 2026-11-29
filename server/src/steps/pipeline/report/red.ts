import { baseBranch } from '../../../git/base-ref';
import { ERROR_CODES } from '../../../contract/reasons/error-codes';
import { type AppConfig, type SwarmloopEnv } from '../../../config/env/env';
import type { EventRepository } from '../../../history/documents/event.repository';
import type { FlakyTestRepository } from '../../../history/stats/flaky-test.repository';
import type { VisitRepository } from '../../../history/visits/visit.repository';
import { root } from '../../../history/files/run-paths';
import type { EnvironmentService } from '../../../environment/environment.service';
import type { OpenedStep } from '../../step-run';
import type { CodeHost } from '../../../integrations/code-host/code-host';
import type { StepContext } from '../../step-core';
import type { StepResult } from '../../contract/step-contract';
import { ARTIFACTS } from '../../contract/artifacts';
import { readFailures } from '../ci/host';
import { pipelineReturn } from '../ci/only';
import { REASON } from '../../../contract/states/run-state';
import { stopEnd, finish } from './result';
import { noteSkippedByPaths } from '../ci/skipped';
import { defaultBranchTests, type DefaultBranchDeps } from './default-branch-tests';
import { saveJobTrace } from './job-trace-log';
import { failureIssues, renderFail, renderUnreadable } from './failure-report';
import type { Seen } from './report';

export interface RedDeps {
  environments: EnvironmentService;
  events: EventRepository;
  visits: VisitRepository;
  config: AppConfig;
  flaky: FlakyTestRepository;
  defaultBranch: DefaultBranchDeps;
}

export async function red(
  deps: RedDeps,
  ctx: StepContext,
  env: SwarmloopEnv,
  seen: Seen[],
  host: CodeHost,
  note = '',
  traces = true,
): Promise<StepResult> {
  const { opened, calls } = ctx;
  // A run swarmloop canceled itself (it comes with a note) has canceled jobs that are its failure; otherwise only failed jobs are.
  const counted = note ? ['failed', 'canceled', 'timed_out'] : ['failed'];
  const failures = traces ? await readFailures(seen, calls, host, counted) : [];
  const unreadable = renderUnreadable(failures);
  if (unreadable) {
    return stopEnd(report(opened, 'pipeline log unavailable', unreadable), REASON.ciLogUnavailable, unreadable);
  }
  failures.forEach((failure, index) => {
    if (!failure.check && failure.trace) {
      failure.log = saveJobTrace(root(deps.config), opened.run.key, opened.run.activeAttempt ?? '', index, failure);
    }
  });
  const rebased = note ? null : await defaultBranchTests(deps.defaultBranch, ctx, failures);
  if (rebased) {
    return rebased;
  }
  for (const failure of failures.filter((item) => !item.check)) {
    if (await deps.flaky.blocks(failure.project, failure.name, mainRef(opened.run.prompt))) {
      return flakyBlock(opened, failure.name);
    }
  }
  await noteSkippedByPaths(deps.environments, opened.run.key, failures);
  const body = traces ? renderFail(failures, seen, note) : `${note.trim()}\n`;
  if (ctx.options.auto && (await sameFailure(ctx, seen))) {
    return finish('failed', report(opened, 'pipeline already failed for this commit', body), 'failed', body);
  }
  if (opened.run.attemptsPipeline >= env.MAX_PIPELINE_RETURNS) {
    const text = report(opened, 'pipeline return limit reached', body);
    return stopEnd(text, REASON.loopLimit, body);
  }
  opened.run.attemptsPipeline += 1;
  const { reason, detail } = await pipelineReturn(failures, seen, ctx, deps.visits, root(deps.config));
  await deps.events.recordLoop(opened.run, 'pipeline', opened.run.attemptsPipeline, reason, detail);
  const issues = failureIssues(failures, body);
  return finish('waiting', report(opened, 'pipeline failed', body), 'waiting', body, issues);
}

/** The ref a flaky record on the main line is compared with: the merge request target. */
export function mainRef(prompt: string | null | undefined): string {
  return baseBranch(prompt) ?? 'main';
}

/** The end of a step that meets a test that already failed and passed on the same code twice. */
export function flakyBlock(opened: OpenedStep, test: string): StepResult {
  const body = `${ERROR_CODES.TEST_FLAKY}: ${test} failed and passed on the same code twice; fix the race, not the test\n`;
  return stopEnd(report(opened, body.trim()), ERROR_CODES.TEST_FLAKY, body);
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
