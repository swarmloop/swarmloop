import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { CodeHost, PipelineRef } from '../../../integrations/code-host/code-host';
import { worktreePath } from '../../../git/repo-names';
import { changedFiles, namedChanged, projectRepos, type ChangedDeps } from './changed-files';
import type { StepContext } from '../../step-core';
import { ARTIFACTS } from '../../contract/artifacts';
import { knownFlaky, type FlakyFinding, type FlakyRecorder } from '../../shared/reports/flaky-recorder';
import { failedJobs, type FailedJob } from './failed-jobs';
import { parsePipelineRefs, type Seen } from './report';

interface FlakyDeps extends ChangedDeps {
  documents: DocumentRepository;
  flaky: FlakyRecorder;
}

/** The code is the same when the sha is the same, or when the commits between differ only in files the failed log names. */
async function sameCode(
  deps: FlakyDeps,
  ctx: StepContext,
  job: FailedJob,
  failedSha: string,
  passedSha: string,
): Promise<boolean> {
  if (failedSha === passedSha) {
    return true;
  }
  const names = await projectRepos(deps, ctx, job.project);
  for (const name of names) {
    const changed = await changedFiles(worktreePath(deps.root, ctx.opened.run.key, name), failedSha, passedSha);
    if (changed === null || namedChanged(changed, job.text).length < changed.length) {
      return false;
    }
  }
  return names.length > 0;
}

/** Whether the failed block names a pipeline that `seen` still holds for its project: the run's own pipeline, re-run on its commit. */
function isSameRun(seen: Seen[], item: FailedJob): boolean {
  const lines = item.text.split('\n');
  return seen.some(
    (entry) => entry.project === item.project && entry.id !== null && lines.includes(`pipeline: ${entry.id}`),
  );
}

/**
 * A pass after a failed log: a job that failed there and passes now on the same code is flaky.
 * It is handed to the one flaky recorder, and the run goes on.
 */
export async function flakyOnPass(
  deps: FlakyDeps,
  ctx: StepContext,
  records: PipelineRef[],
  seen: Seen[],
  host: CodeHost,
): Promise<void> {
  const { opened } = ctx;
  const failedId = (await deps.documents.latestIds(opened.run.id, [ARTIFACTS.pipelineLog.kind])).get(
    ARTIFACTS.pipelineLog.kind,
  );
  const failedBody =
    failedId === undefined
      ? null
      : await deps.documents.bodyBefore(opened.run.key, ARTIFACTS.pipelineLog.kind, failedId + 1);
  if (failedId === undefined || !failedBody?.split('\n').some((line) => line.trim() === 'result: fail')) {
    return;
  }
  const failed = { id: failedId, body: failedBody };
  const refBody = await deps.documents.bodyBefore(opened.run.key, ARTIFACTS.pipelineRef.kind, failed.id);
  const earlier = parsePipelineRefs(refBody ?? '');
  const known = await knownFlaky(ctx);
  const found: FlakyFinding[] = [];
  for (const item of failedJobs(failed.body)) {
    const passing = seen
      .find((entry) => entry.project === item.project)
      ?.jobs.find((entry) => entry.name === item.job && entry.status === 'success');
    const current = records.find((ref) => ref.project === item.project);
    // A re-run of the run's own pipeline is on the commit that pipeline ran, so the sha of the earlier ref is not read.
    const failedSha = isSameRun(seen, item) ? current?.sha : earlier.find((ref) => ref.project === item.project)?.sha;
    if (!passing || !failedSha || !current?.sha || [...known, ...found.map((entry) => entry.test)].includes(item.job)) {
      continue;
    }
    if (!(await sameCode(deps, ctx, item, failedSha, current.sha))) {
      continue;
    }
    const passed = await host.readJobTrace(item.project, passing.id);
    found.push({
      project: item.project,
      test: item.job,
      ref: current.ref,
      seed: /seed[=: ]+(\d+)/i.exec(item.text)?.[1] ?? '',
      failedLog: item.text,
      passedLog: passed.trace,
    });
  }
  if (found.length > 0) {
    await deps.flaky.record(ctx, found, () => Promise.resolve(host));
  }
}
