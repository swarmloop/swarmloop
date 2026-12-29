import { sep } from 'path';
import type { RebaseHosts } from '../../git/rebase/types';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { git, GIT_LIMITS } from '../../git/git';
import { fetchBranch } from '../../git/rebase';
import type { CheckoutRepository } from '../../history/accounts/checkout.repository';

export interface Checkout {
  name: string;
  path: string;
}

/** What a worktree is created from: an existing branch, or a new branch at a ref. */
export interface Base {
  ref: string;
  create: boolean;
  /** Commits of the local branch that the published commit lacks. */
  adopted: number;
}

/**
 * The first source that exists: the local branch, `origin/<branch>` after a fetch, the published SHA. `worktrees` is
 * swarmloop's worktrees root, whose branches a person's checkout may not hold.
 */
export async function baseOf(
  origins: CheckoutRepository,
  worktrees: string,
  checkout: Checkout,
  branch: string,
  sha: string | null,
  hosts: RebaseHosts,
): Promise<Base | null> {
  const remote = await fetched(origins, checkout, branch, hosts);
  if (await has(checkout.path, `refs/heads/${branch}`)) {
    await assertFree(worktrees, checkout, branch);
    await assertNotDiverged(checkout, branch, remote, sha);
    return { ref: branch, create: false, adopted: await unpublished(checkout, branch, sha) };
  }
  if (remote) {
    return { ref: `origin/${branch}`, create: true, adopted: 0 };
  }
  if (sha && (await has(checkout.path, `${sha}^{commit}`))) {
    return { ref: sha, create: true, adopted: 0 };
  }
  return null;
}

/** True when origin has the branch. A fetch that fails counts as a branch that is gone. */
async function fetched(
  origins: CheckoutRepository,
  checkout: Checkout,
  branch: string,
  hosts: RebaseHosts,
): Promise<boolean> {
  try {
    return await fetchBranch(checkout.path, checkout.name, await origins.originOf(checkout.name), branch, hosts);
  } catch {
    return false;
  }
}

/** The branch may not be checked out in a person's checkout or worktree. Swarmloop's own worktrees do not count. */
async function assertFree(worktrees: string, checkout: Checkout, branch: string): Promise<void> {
  const own = worktrees + sep;
  const listed = await git(['-C', checkout.path, 'worktree', 'list', '--porcelain'], undefined, {
    timeoutMs: GIT_LIMITS.worktree,
  });
  for (const block of listed.split('\n\n')) {
    const lines = block.split('\n');
    const path = lines.find((line) => line.startsWith('worktree '))?.slice('worktree '.length);
    if (path && !path.startsWith(own) && lines.includes(`branch refs/heads/${branch}`)) {
      throw new SwarmloopError(
        `${checkout.name} branch ${branch} is checked out in ${path}. Switch that checkout to another branch, or let swarmloop continue on a copy: swarmloop/${branch}, pushed to ${branch} on the same remote with lease.`,
        { code: ERROR_CODES.BRANCH_IN_USE },
      );
    }
  }
}

/** Local and remote both moved off the published commit and neither holds the other: only a person can join them. */
async function assertNotDiverged(
  checkout: Checkout,
  branch: string,
  remote: boolean,
  sha: string | null,
): Promise<void> {
  if (!remote) {
    return;
  }
  const local = await git(['-C', checkout.path, 'rev-parse', `refs/heads/${branch}`], undefined, {
    timeoutMs: GIT_LIMITS.query,
  });
  const origin = await git(['-C', checkout.path, 'rev-parse', `refs/remotes/origin/${branch}`], undefined, {
    timeoutMs: GIT_LIMITS.query,
  });
  const moved = sha === null || (local !== sha && origin !== sha);
  if (moved && !(await isAncestor(checkout.path, local, origin)) && !(await isAncestor(checkout.path, origin, local))) {
    throw new SwarmloopError(
      `${checkout.name} branch ${branch} diverged: local ${local.slice(0, 8)} and origin ${origin.slice(0, 8)} each have commits the other lacks. Nothing was pushed. Join them in your checkout.`,
      { code: ERROR_CODES.BRANCH_DIVERGED },
    );
  }
}

/** Commits on the local branch that the published commit lacks: the run continues from that tip. */
async function unpublished(checkout: Checkout, branch: string, sha: string | null): Promise<number> {
  if (!sha || !(await has(checkout.path, `${sha}^{commit}`))) {
    return 0;
  }
  return Number(
    await git(['-C', checkout.path, 'rev-list', '--count', `${sha}..refs/heads/${branch}`], undefined, {
      timeoutMs: GIT_LIMITS.query,
    }),
  );
}

async function has(cwd: string, ref: string): Promise<boolean> {
  try {
    await git(['-C', cwd, 'cat-file', '-e', ref], undefined, { timeoutMs: GIT_LIMITS.query, answers: [1, 128] });
    return true;
  } catch {
    return false;
  }
}

async function isAncestor(cwd: string, older: string, newer: string): Promise<boolean> {
  try {
    await git(['-C', cwd, 'merge-base', '--is-ancestor', older, newer], undefined, {
      timeoutMs: GIT_LIMITS.query,
      answers: [1],
    });
    return true;
  } catch {
    return false;
  }
}
