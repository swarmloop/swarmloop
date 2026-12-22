import { git } from '../../../git/git';
import { checkedRepoNames, worktreePath } from '../../../git/repo-names';
import { withWorktree } from '../../../git/worktree-lock';
import type { StepContext } from '../../step-core';
import { ARTIFACTS } from '../../contract/artifacts';
import { originProject, type StoredOrigins } from './report';

/** What the changed files need from the pipeline step: the run's root folder and the stored origins. */
export interface ChangedDeps {
  root: string;
  origins: StoredOrigins;
}

/** The files that differ between two commits of the checkout at `cwd`, or null when git cannot tell. */
export function changedFiles(cwd: string, from: string, to: string): Promise<string[] | null> {
  return withWorktree(cwd, async () => {
    try {
      return (await git(['-C', cwd, 'diff', '--name-only', from, to])).split('\n').filter(Boolean);
    } catch {
      return null;
    }
  });
}

/** The changed files whose path the log names: a log that names none of them is outside the change. */
export function namedChanged(changed: string[], log: string): string[] {
  return changed.filter((file) => log.includes(file));
}

/** The repos of the run whose stored origin is `project`; none when the repo list is missing or invalid. */
export async function projectRepos(deps: ChangedDeps, ctx: StepContext, project: string): Promise<string[]> {
  const lines = await ctx.reread(ARTIFACTS.repos);
  if (!lines || lines.length === 0) {
    return [];
  }
  let names: string[];
  try {
    names = checkedRepoNames(lines);
  } catch {
    return [];
  }
  const found: string[] = [];
  for (const name of names) {
    if ((await originProject(deps.origins, name)) === project) {
      found.push(name);
    }
  }
  return found;
}

/**
 * The files the run changes on `project` up to `sha`: each of its repos diffed from the base tip the run recorded.
 * Null when a base tip, the repo list or git is not available, so the changes are not known.
 */
export async function runChangedFiles(
  deps: ChangedDeps,
  ctx: StepContext,
  project: string,
  sha: string,
): Promise<string[] | null> {
  const names = await projectRepos(deps, ctx, project);
  const files: string[] = [];
  for (const name of names) {
    const base = ctx.opened.run.baseTips?.[name];
    if (!base) {
      return null;
    }
    const changed = await changedFiles(worktreePath(deps.root, ctx.opened.run.key, name), base, sha);
    if (changed === null) {
      return null;
    }
    files.push(...changed);
  }
  return names.length > 0 ? files : null;
}
