import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { CodeHost, PipelineRef } from '../../../integrations/code-host/code-host';
import { git } from '../../../git/git';
import { checkedRepoNames, worktreePath } from '../../../git/repo-names';
import { withWorktree } from '../../../git/worktree-lock';
import type { StepContext } from '../../step-core';
import { ARTIFACTS } from '../../contract/artifacts';
import { knownFlaky, type FlakyFinding, type FlakyRecorder } from '../../shared/reports/flaky-recorder';
import { failedJobs, type FailedJob } from './failed-jobs';
import { originProject, parsePipelineRefs, type Seen, type StoredOrigins } from './report';

interface FlakyDeps {
  documents: DocumentRepository;
  flaky: FlakyRecorder;
  root: string;
  origins: StoredOrigins;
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
  const lines = await ctx.reread(ARTIFACTS.repos);
  if (!lines || lines.length === 0) {
    return false;
  }
  let names: string[];
  try {
    names = checkedRepoNames(lines);
  } catch {
    return false;
  }
  let matched = false;
  for (const name of names) {
    if ((await originProject(deps.origins, name)) !== job.project) {
      continue;
    }
    const cwd = worktreePath(deps.root, ctx.opened.run.key, name);
    const verdict = await withWorktree(cwd, async () => {
      try {
        const changed = (await git(['-C', cwd, 'diff', '--name-only', failedSha, passedSha]))
          .split('\n')
          .filter(Boolean);
        return changed.every((path) => job.text.includes(path)) ? ('same' as const) : ('differs' as const);
      } catch {
        return 'differs' as const;
      }
    });
    if (verdict === 'differs') {
      return false;
    }
    matched ||= verdict === 'same';
  }
  return matched;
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
    const failedSha = earlier.find((ref) => ref.project === item.project)?.sha;
    const current = records.find((ref) => ref.project === item.project);
    if (!passing || !failedSha || !current?.sha || [...known, ...found.map((entry) => entry.test)].includes(item.job)) {
      continue;
    }
    if (!(await sameCode(deps, ctx, item, failedSha, current.sha))) {
      continue;
    }
    const passed = await host.readJobTrace(item.project, passing.id);
    ctx.calls.push(...passed.httpCalls);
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
