import { isEpic } from '../../../contract/steps/subtask';
import { Injectable } from '@nestjs/common';
import { existsSync, statSync } from 'fs';
import { rm } from 'fs/promises';
import { join } from 'path';
import { root } from '../../../history/files/run-paths';
import { SwarmloopError } from '../../../core/errors/swarmloop-error';
import { porcelainPaths } from '../../../git/commit-paths';
import { git, gitDetail, gitMissing, gitRaw } from '../../../git/git';
import { worktreePath } from '../../../git/repo-names';
import { withWorktree } from '../../../git/worktree-lock';
import type { RunEntity } from '../../../history/runs/run.entity';
import { StepKernel } from '../../step-kernel';
import { RunNames } from '../reports/run-names';
import { repositoryScreens } from '../../../environment/screens/repository-screens';
import { foreignPaths, ownWrites, picturedDrawings, type PlanWrites } from './own-writes';

/** Puts a run's worktree on the branch of its requirements, leaving another run's commits under a ref. */
@Injectable()
export class BranchCheckout {
  constructor(
    private readonly kernel: StepKernel,
    private readonly names: RunNames,
  ) {}

  /** The branch of a repository of the run, as stored when the branch step ran. */
  branchFor(run: Pick<RunEntity, 'key' | 'parentRunId' | 'taskId' | 'title'>, repo: string): Promise<string> {
    return this.names.branch(run, repo);
  }

  /** Puts a repository added to the run on its branch, storing the name first when it has none. */
  async ensure(run: RunEntity, repo: string, committed: boolean): Promise<void> {
    const lines = await this.names.store(run, [repo], isEpic(run));
    await this.checkout(run.key, repo, lines.get(repo) ?? '', committed, { mockups: [], pictured: [] });
  }

  /** Puts the worktree on the branch. `writes` are the plan's own writes, which the switch carries onto it; the pictured pages are among them. */
  async checkout(key: string, repo: string, branch: string, committed: boolean, writes: PlanWrites): Promise<void> {
    const worktree = worktreePath(root(this.kernel.config), key, repo);
    if (!existsSync(worktree) || !statSync(worktree).isDirectory()) {
      throw new SwarmloopError(`${repo} is not a worktree`);
    }
    await withWorktree(worktree, () => this.switchTo(worktree, repo, branch, committed, writes));
  }

  private async switchTo(
    worktree: string,
    repo: string,
    branch: string,
    committed: boolean,
    writes: PlanWrites,
  ): Promise<void> {
    const current = await git(['-C', worktree, 'branch', '--show-current']);
    if (current === branch) {
      return;
    }
    const foreign = await this.foreignChanges(worktree, writes);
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

  /**
   * What the worktree holds that the run did not write itself: the plan's own writes are not counted, by the rule the
   * mockups check reads them with. An earlier drawing of a page the plan now pictures is put back as HEAD holds it.
   */
  private async foreignChanges(worktree: string, writes: PlanWrites): Promise<string[]> {
    const status = await gitRaw(['-C', worktree, 'status', '--porcelain=v1', '-z', '-uall']);
    const paths = porcelainPaths(status);
    if (paths.length === 0) {
      return paths;
    }
    const environment = (await repositoryScreens(worktree))?.environment;
    const drawings = picturedDrawings(environment, writes);
    const changed = paths.filter((path) => drawings.includes(path));
    for (const path of changed) {
      await putBack(worktree, path);
    }
    const left = paths.filter((path) => !changed.includes(path));
    return foreignPaths(worktree, left, ownWrites(environment, writes.mockups, writes.pictured));
  }
}

/** The path as HEAD holds it: restored when HEAD has it, removed when it does not. */
async function putBack(worktree: string, path: string): Promise<void> {
  if ((await git(['-C', worktree, 'ls-tree', '--name-only', 'HEAD', '--', path])) === '') {
    await rm(join(worktree, path), { force: true });
    return;
  }
  await git(['-C', worktree, 'restore', '--source=HEAD', '--staged', '--worktree', '--', path]);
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
