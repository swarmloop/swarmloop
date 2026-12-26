import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { CodeHost, PipelineRef } from '../../../integrations/code-host/code-host';
import { worktreePath } from '../../../git/repo-names';
import { changedFiles, namedChanged, projectRepos, type ChangedDeps } from './changed-files';
import type { StepContext } from '../../step-core';
import { ARTIFACTS } from '../../contract/artifacts';
import { knownFlaky, type FlakyFinding, type FlakyRecorder } from '../../shared/reports/flaky-recorder';
import { ciJobsOf, type CiJob } from './ci-job-list';
import type { CiJobsRun } from './ci-jobs';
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

/** The run's latest pipeline log when it is a failed one, with its document id; null when there is none or it is not a failure. */
async function latestFailedLog(deps: FlakyDeps, ctx: StepContext): Promise<{ id: number; body: string } | null> {
  const { run } = ctx.opened;
  const id = (await deps.documents.latestIds(run.id, [ARTIFACTS.pipelineLog.kind])).get(ARTIFACTS.pipelineLog.kind);
  const body = id === undefined ? null : await deps.documents.bodyBefore(run.key, ARTIFACTS.pipelineLog.kind, id + 1);
  return id !== undefined && body?.split('\n').some((line) => line.trim() === 'result: fail') ? { id, body } : null;
}

/** The job of the project's CI that has the failed job's name and passed. */
function passingJob(seen: Seen[], item: FailedJob): CiJob | undefined {
  const entry = seen.find((candidate) => candidate.project === item.project);
  return (entry ? ciJobsOf(entry) : []).find((job) => job.name === item.job && job.status === 'success');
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
  jobsRun: CiJobsRun,
): Promise<void> {
  const { opened } = ctx;
  const failed = await latestFailedLog(deps, ctx);
  if (!failed) {
    return;
  }
  const refBody = await deps.documents.bodyBefore(opened.run.key, ARTIFACTS.pipelineRef.kind, failed.id);
  const earlier = parsePipelineRefs(refBody ?? '');
  const known = await knownFlaky(ctx);
  const found: FlakyFinding[] = [];
  for (const item of failedJobs(failed.body)) {
    const passing = passingJob(seen, item);
    const current = records.find((ref) => ref.project === item.project);
    // A re-run of the run's own pipeline is on the commit that pipeline ran, so the sha of the earlier ref is not read.
    const failedSha = isSameRun(seen, item) ? current?.sha : earlier.find((ref) => ref.project === item.project)?.sha;
    if (!passing || !failedSha || !current?.sha || [...known, ...found.map((entry) => entry.test)].includes(item.job)) {
      continue;
    }
    if (!(await sameCode(deps, ctx, item, failedSha, current.sha))) {
      continue;
    }
    const passed = await host.readJobTrace(item.project, passing.jobId);
    found.push({
      project: item.project,
      repository: await jobsRun.repositoryOf(item.project),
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
