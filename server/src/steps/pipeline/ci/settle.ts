import type { SwarmloopEnv } from '../../../config/env/env';
import type { CodeHost } from '../../../integrations/code-host/code-host';
import type { CodeHostRegistry } from '../../../integrations/code-host/code-host.registry';
import type { CheckoutRepository } from '../../../history/accounts/checkout.repository';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { EventRepository } from '../../../history/documents/event.repository';
import type { FlowRepository } from '../../../history/documents/flow.repository';
import type { RunRepository } from '../../../history/runs/run.repository';
import type { RunStop } from '../../../agent/run/stop';
import type { RunRebase } from '../../run-rebase';
import type { StepContext } from '../../step-core';
import type { StepResult } from '../../contract/step-contract';
import type { CiJobRepository } from '../../../history/checks-figures/ci-job.repository';
import type { RepositoryAccess } from '../../shared/git-work/repository-access';
import type { FlakyRecorder } from '../../shared/reports/flaky-recorder';
import type { RepositoryAccess } from '../../shared/git-work/repository-access';
import { backToReview, staleGates } from '../delivery/stale-gates';
import { markReady } from '../delivery/draft';
import { missingPipeline, missingRuns } from './missing-pipeline';
import { noCiLines, withNoCiCode, type CiScope } from './no-ci';
import { renderNone, renderPass, verdictOf, type Seen } from '../report/report';
import { ciJobsRun, keepCiJobs } from '../report/ci-jobs';
import { flakyOnPass } from '../report/flaky-tests';
import { finish } from '../report/result';
import { report } from '../report/red';

/** What settle needs from the pipeline step: the flows, the runs and the stop, the stored repos and documents, and the registry. */
export interface SettleDeps {
  flows: FlowRepository;
  runs: RunRepository;
  events: EventRepository;
  rebase: RunRebase;
  runStop: RunStop;
  checkouts: CheckoutRepository;
  documents: DocumentRepository;
  flaky: FlakyRecorder;
  ciJobs: CiJobRepository;
  registry: CodeHostRegistry;
  root: string;
  access: RepositoryAccess;
}

/**
 * The wait ended with a green or absent verdict. A project with CI that showed no run is a missing pipeline; one with
 * no merge conflict or closed request to explain it and a draft request has the draft marked ready first. For the
 * rest: stale gates, an absent draft or the pass. The projects left out at the start are named in the log.
 * `readyDraft` marks a draft ready and watches CI again; it resolves to null when no request is a draft.
 */
export async function settle(
  deps: SettleDeps,
  ctx: StepContext,
  env: SwarmloopEnv,
  scope: CiScope,
  seen: Seen[],
  host: CodeHost,
  readyDraft: () => Promise<StepResult | null>,
): Promise<StepResult> {
  const { opened } = ctx;
  const { records, dropped } = scope;
  const verdict = verdictOf(seen);
  const stale = async () => staleGates(ctx, deps.root, await deps.flows.activePhases(opened.run.id), deps.access);
  const missing = await missingRuns(ctx, deps.checkouts, seen);
  if (missing && missing.length > 0) {
    return missingPipeline({
      ctx,
      runs: deps.runs,
      events: deps.events,
      rebase: deps.rebase,
      halted: () => deps.runStop.halted(opened.run.key),
      root: deps.root,
      origins: deps.checkouts,
      access: deps.access,
      limit: env.MAX_PIPELINE_RETURNS,
      host,
      records,
      seen,
      missing,
      readyDraft: async () => (verdict === 'absent' && !(await stale()) ? readyDraft() : null),
    });
  }
  const noCiLog = noCiLines(dropped);
  if (await stale()) {
    return backToReview(ctx, deps.flows);
  }
  if (verdict === 'absent') {
    const handedOver = await readyDraft();
    if (handedOver) {
      return handedOver;
    }
    const body = `${renderNone(seen)}${noCiLog}`;
    return withNoCiCode(finish('ok', report(opened, 'nothing started', body), 'done', body));
  }
  const warnings = seen.flatMap((item) =>
    item.jobs.filter((job) => job.status === 'failed' && job.allowFailure).map((job) => `${item.project} ${job.name}`),
  );
  const jobsRun = ciJobsRun({ root: deps.root, origins: deps.checkouts }, ctx);
  await keepCiJobs(deps.ciJobs, jobsRun, seen);
  await flakyOnPass(
    { documents: deps.documents, flaky: deps.flaky, root: deps.root, origins: deps.checkouts },
    ctx,
    records,
    seen,
    host,
    jobsRun,
  );
  const body = `${renderPass(seen, warnings)}${noCiLog}`;
  await markReady(ctx, deps.registry);
  return finish('ok', report(opened, 'pipeline done', body), 'done', body);
}
