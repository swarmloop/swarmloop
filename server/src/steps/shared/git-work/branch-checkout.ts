import { isEpic } from '../../../contract/steps/subtask';
import { Injectable } from '@nestjs/common';
import { existsSync, statSync } from 'fs';
import { root } from '../../../history/files/run-paths';
import { SwarmloopError } from '../../../core/errors/swarmloop-error';
import { porcelainPaths } from '../../../git/commit-paths';
import { git, gitDetail, gitMissing, gitRaw } from '../../../git/git';
import { worktreePath } from '../../../git/repo-names';
import { withWorktree } from '../../../git/worktree-lock';
import type { RunEntity } from '../../../history/runs/run.entity';
import { StepKernel } from '../../step-kernel';
import { RunNames } from '../reports/run-names';
import { CheckoutService } from './checkout.service';

/** Puts a run's worktree on the branch of its requirements, leaving another run's commits under a ref. */
@Injectable()
export class BranchCheckout {
  constructor(
    private readonly kernel: StepKernel,
    private readonly names: RunNames,
    private readonly checkouts: CheckoutService,
  ) {}

  /**
   * Records the copies of read-only repositories that the branch step leaves detached. A copy with the record is put back
   * on the branch once its repository is written again; a copy without it is never reset.
   */
  async leaveDetached(key: string, repos: string[]): Promise<void> {
    for (const repo of repos) {
      const worktree = worktreePath(root(this.kernel.config), key, repo);
      if (existsSync(worktree)) {
        await this.checkouts.recordScratch(worktree, true);
      }
    }
  }

  /** The branch of a repository of the run, as stored when the branch step ran. */
  branchFor(run: Pick<RunEntity, 'id' | 'key' | 'parentRunId' | 'taskId' | 'title'>, repo: string): Promise<string> {
    return this.names.branch(run, repo);
  }

  /** Whether the run's branch step is done: only then do its written repositories have a branch to join. */
  async made(runId: number): Promise<boolean> {
    const stats = await this.kernel.visits.listStats(runId);
    return [...stats].reverse().find((stat) => stat.step === 'branch')?.status === 'done';
  }

  /** Puts a repository added to the run on its branch, storing the name first when it has none. */
  async ensure(run: RunEntity, repo: string, committed: boolean): Promise<void> {
    const lines = await this.names.store(run, [repo], isEpic(run));
    await this.checkout(run.key, repo, lines.get(repo) ?? '', committed);
  }

  /**
   * Puts the worktree on the branch. A changed path the run did not write makes the switch refuse. The read-only record
   * goes first: a copy on its way to a branch is never treated as one a person may have detached.
   */
  async checkout(key: string, repo: string, branch: string, committed: boolean): Promise<void> {
    const worktree = worktreePath(root(this.kernel.config), key, repo);
    if (!existsSync(worktree) || !statSync(worktree).isDirectory()) {
      throw new SwarmloopError(`${repo} is not a worktree`);
    }
    await this.checkouts.recordScratch(worktree, false);
    await withWorktree(worktree, () => this.switchTo(worktree, repo, branch, committed));
  }

  private async switchTo(worktree: string, repo: string, branch: string, committed: boolean): Promise<void> {
    const current = await git(['-C', worktree, 'branch', '--show-current']);
    if (current === branch) {
      return;
    }
    const foreign = await this.foreignChanges(worktree);
    if (foreign.length > 0) {
      throw new SwarmloopError(`${repo} worktree is dirty: ${foreign.join(', ')}`);
    }
    try {
      if (await hasBranch(worktree, branch)) {
        if (committed) {
          await git(['-C', worktree, 'switch', branch]);
          return;
        }
        // Someone else's branch starts again from the current base, so the run gets today's code and .swarmloop.json.
        // Its commits stay under refs/swarmloop/earlier/, and the next push replaces the remote branch with a lease.
        if (!(await isAncestor(worktree, branch, 'HEAD'))) {
          const tip = await git(['-C', worktree, 'rev-parse', `refs/heads/${branch}`]);
          await git(['-C', worktree, 'update-ref', `refs/swarmloop/earlier/${branch}`, tip]);
        }
        await git(['-C', worktree, 'switch', '-C', branch]);
        return;
      }
      await git(['-C', worktree, 'switch', '-c', branch]);
    } catch (error) {
      if (error instanceof SwarmloopError) {
        throw error;
      }
      throw new SwarmloopError(`${repo} branch failed: ${gitDetail(error)}`);
    }
  }

  /** Every changed path of the worktree: before its branch exists the run has written none, so each one is foreign. */
  private async foreignChanges(worktree: string): Promise<string[]> {
    const status = await gitRaw(['-C', worktree, 'status', '--porcelain=v1', '-z', '-uall']);
    return porcelainPaths(status);
  }
}

async function isAncestor(worktree: string, older: string, newer: string): Promise<boolean> {
  try {
    await git(['-C', worktree, 'merge-base', '--is-ancestor', older, newer], undefined, { answers: [1] });
    return true;
  } catch {
    return false;
  }
}

async function hasBranch(worktree: string, branch: string): Promise<boolean> {
  try {
    await git(['-C', worktree, 'show-ref', '--verify', '--quiet', `refs/heads/${branch}`], undefined, { answers: [1] });
    return true;
  } catch (error) {
    if (gitMissing(error)) {
      return false;
    }
    throw error;
  }
}
