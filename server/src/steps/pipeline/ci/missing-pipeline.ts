import type { RunRepository } from '../../../history/runs/run.repository';
import type { RunEntity } from '../../../history/entities';
import type { RepositoryAccess } from '../../shared/git-work/repository-access';
import type { EventRepository } from '../../../history/documents/event.repository';
import type { StepResult } from '../../contract/step-contract';
import { ERROR_CODES } from '../../../contract/reasons/error-codes';
import { stopRoute } from '../../contract/route';
import type { CodeHost, PipelineDiagnosis, PipelineRef } from '../../../integrations/code-host/code-host';
import type { RunRebase } from '../../run-rebase';
import type { StepContext } from '../../step-core';
import { git } from '../../../git/git';
import { checkedRepoNames, worktreePath } from '../../../git/repo-names';
import { withWorktree } from '../../../git/worktree-lock';
import { originProject, type Seen, type StoredOrigins } from '../report/report';
import { ARTIFACTS } from '../../contract/artifacts';
import { moveOnConflict } from '../../shared/base-moves/conflict-move';
import { waitForCi } from './not-started';

/** Asks the host why for each record whose seen project shows no run, one after another. */
export async function diagnoseMissing(
  host: CodeHost,
  records: PipelineRef[],
  seen: Seen[],
): Promise<{ ref: PipelineRef; diagnosis: PipelineDiagnosis }[]> {
  const causes: { ref: PipelineRef; diagnosis: PipelineDiagnosis }[] = [];
  for (const ref of records.filter((ref) =>
    seen.some((item) => item.project === ref.project && item.runs.length === 0),
  )) {
    causes.push({ ref, diagnosis: await host.diagnoseMissingPipeline(ref) });
  }
  return causes;
}

/** Only the trigger is automatic. Rebase itself is the action used by the API button. */
export async function missingPipeline(input: {
  ctx: StepContext;
  runs: RunRepository;
  events: EventRepository;
  rebase: Pick<RunRebase, 'rebase'>;
  halted: () => boolean;
  root: string;
  origins: StoredOrigins;
  access: Pick<RepositoryAccess, 'written'>;
  limit: number;
  host: CodeHost;
  records: PipelineRef[];
  seen: Seen[];
  missing: string[];
  /** Called when no conflict or closed request explains the missing runs: a result that goes on, or null to wait for CI. */
  readyDraft: () => Promise<StepResult | null>;
}): Promise<StepResult> {
  const { ctx, runs, events, rebase, host, records, seen } = input;
  const run = ctx.opened.run;
  const notes = [input.missing.map((repo) => `${repo} CI did not start`).join(', ')];
  const conflicts: PipelineRef[] = [];
  const conflictReasons: string[] = [];
  const unexplained: PipelineRef[] = [];
  let closed = false;
  for (const { ref, diagnosis } of await diagnoseMissing(host, records, seen)) {
    notes.push(`project: ${ref.project}`, `ref: ${ref.ref}`, `sha: ${ref.sha ?? 'unknown'}`);
    if (!diagnosis.code) unexplained.push(ref);
    if (diagnosis.reason) notes.push(diagnosis.reason);
    if (diagnosis.code === 'merge-conflict') {
      conflicts.push(ref);
      if (diagnosis.reason) conflictReasons.push(diagnosis.reason);
    }
    if (diagnosis.code === 'closed') closed = true;
  }
  const end = (outcome: 'failed' | 'waiting', detail?: string): StepResult => {
    const line = `${ctx.opened.startedAt} ${[...notes, detail].filter(Boolean).join('\n')}`;
    return {
      route:
        outcome === 'waiting'
          ? stopRoute(ERROR_CODES.CI_NOT_RUN, line)
          : { to: 'fail', error: { code: outcome, message: line } },
      summary: line,
      outputs: [],
      visit: { status: outcome },
    };
  };
  if (closed) return end('waiting');
  if (conflicts.length === 0) {
    if (unexplained.length === 0) return end('failed');
    return (await input.readyDraft()) ?? waitForCi({ ctx, events, host, refs: unexplained, notes });
  }
  const changed = await changedWorktree(input.root, run, ctx, records, input.origins, input.access);
  if (changed) return end('waiting', changed);
  return moveOnConflict({
    ctx,
    runs,
    events,
    rebase,
    halted: input.halted,
    limit: input.limit,
    from: 'pipeline',
    notes,
    hostConflict: conflictReasons.join('\n'),
    outputs: [{ artifact: ARTIFACTS.pipelineLog, value: `result: rebase\n${notes.join('\n')}\n` }],
  });
}

/** The first written repository whose published SHA, branch or files changed. A read-only copy is never published, so it blocks nothing. */
async function changedWorktree(
  root: string,
  run: RunEntity,
  ctx: StepContext,
  refs: PipelineRef[],
  origins: StoredOrigins,
  access: Pick<RepositoryAccess, 'written'>,
): Promise<string | null> {
  const names = await access.written(run, checkedRepoNames((await ctx.reread(ARTIFACTS.repos)) ?? []));
  for (const repo of names) {
    const cwd = worktreePath(root, run.key, repo);
    const project = await originProject(origins, repo);
    const unchanged = await withWorktree(cwd, async () => {
      const ref = refs.find((ref) => ref.project === project);
      const [head, branch, dirty] = await Promise.all([
        git(['-C', cwd, 'rev-parse', 'HEAD']),
        git(['-C', cwd, 'branch', '--show-current']),
        git(['-C', cwd, 'status', '--porcelain']),
      ]);
      return Boolean(ref?.sha && ref.sha === head && ref.ref === branch && !dirty);
    });
    if (!unchanged) {
      return `${repo}: published SHA, local branch or working files changed; automatic rebase was blocked`;
    }
  }
  return null;
}

/**
 * Repo names whose origin project is watched (it is in `seen`, the scope the code host's CI answer decided) and showed
 * no run and no check. A repository with no origin project, or whose project is not watched (the run did not change
 * it), is left out. Null when the repo list is missing.
 */
export async function missingRuns(ctx: StepContext, origins: StoredOrigins, seen: Seen[]): Promise<string[] | null> {
  const repos = await checkedRepos(ctx, origins);
  if (!repos) {
    return null;
  }
  return repos
    .filter(({ project }) => {
      const run = seen.find((item) => item.project === project);
      return run && run.runs.length === 0 && run.checks.length === 0;
    })
    .map(({ name }) => name);
}

/** The run's checked repositories, with the origin project of each (null when it has none). Null when the repo list is missing or unreadable. */
async function checkedRepos(
  ctx: StepContext,
  origins: StoredOrigins,
): Promise<{ name: string; project: string | null }[] | null> {
  const lines = await ctx.reread(ARTIFACTS.repos);
  if (!lines || lines.length === 0) {
    return null;
  }
  let names: string[];
  try {
    names = checkedRepoNames(lines);
  } catch {
    return null;
  }
  return Promise.all(names.map(async (name) => ({ name, project: await originProject(origins, name) })));
}
