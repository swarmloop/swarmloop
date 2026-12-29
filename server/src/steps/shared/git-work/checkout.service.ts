import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'fs';
import { isAbsolute, join } from 'path';
import { Injectable } from '@nestjs/common';
import { root } from '../../../history/files/run-paths';
import {
  assignCodeHost,
  CodeHostRegistry,
  type CodeHostName,
} from '../../../integrations/code-host/code-host.registry';
import { SwarmloopError } from '../../../core/errors/swarmloop-error';
import { git, GIT_LIMITS, gitDetail } from '../../../git/git';
import { storedBase } from '../../../git/rebase';
import { git as quietGit } from '../../../git/worktree-tree';
import { withWorktree } from '../../../git/worktree-lock';
import { assertRepoAllowed, CHECKOUT_NAME, resolveCheckoutPath } from '../../../config/agents/checkout-path';
import { CheckoutRepository } from '../../../history/accounts/checkout.repository';
import { StepKernel } from '../../step-kernel';
import { RepositoryAccess } from './repository-access';

/** The file in a copy's git dir that records it stood as read only, until a branch is put on it. */
export const SCRATCH_RECORD = 'swarmloop-scratch';

/** Puts the run's worktrees in place: one detached worktree per project, at the stored base. */
@Injectable()
export class CheckoutService {
  constructor(
    private readonly kernel: StepKernel,
    private readonly registry: CodeHostRegistry,
    private readonly origins: CheckoutRepository,
    private readonly access: RepositoryAccess,
  ) {}

  /** Puts the names on detached worktrees; a read-only one stands on main. Returns the run's read-only names. */
  async ensureDetached(
    run: { id: number; parentRunId: number | null; key: string; codeHost: string; startedBy?: string | null },
    names: string[],
    prompt: string | null,
    replace: boolean,
  ): Promise<string[]> {
    const readOnly = await this.access.readOnly(run);
    const hosts: (CodeHostName | null)[] = [];
    for (const name of names) {
      const located = await this.prepareCheckout(
        run.key,
        { name, path: '' },
        prompt,
        run.startedBy,
        run.codeHost,
        readOnly.includes(name),
      );
      hosts.push(await this.classified(located));
    }
    assignCodeHost(run, hosts, replace);
    return readOnly;
  }

  /**
   * Puts the worktree of a repository on its stored base. A `scratch` (read-only) copy starts from main, whatever the
   * prompt names, and a dirty one is left as it is. A written copy that stood read only is discarded first.
   */
  async prepareCheckout(
    key: string,
    checkout: { name: string; path: string },
    prompt: string | null,
    startedBy?: string | null,
    codeHost?: string,
    scratch = false,
  ): Promise<{ name: string; path: string }> {
    const { located, hosts } = await this.locate(checkout, startedBy, codeHost);
    const ref = await storedBase(
      located.path,
      located.name,
      await this.origins.originOf(located.name),
      scratch ? null : prompt,
      hosts,
      'prepare',
    );
    const worktree = join(root(this.kernel.config), 'worktrees', key, located.name);
    if (!existsSync(worktree)) {
      mkdirSync(join(root(this.kernel.config), 'worktrees', key), { recursive: true });
      await this.addWorktree(key, located, worktree, ref);
      await this.settle(key, located, worktree, scratch);
      return located;
    }
    if (!(await this.registered(located, worktree))) {
      if (!leftoverOnly(worktree)) {
        throw new SwarmloopError(`${located.name} worktree path is not empty`);
      }
      rmSync(worktree, { recursive: true, force: true });
      await this.addWorktree(key, located, worktree, ref);
      await this.settle(key, located, worktree, scratch);
      return located;
    }
    if (!scratch) {
      await this.recordScratch(worktree, false);
    }
    if (ref !== 'HEAD') {
      await this.align(located, worktree, ref, scratch);
      await this.recordTip(key, located.name, worktree);
      if (scratch) {
        await this.recordScratch(worktree, true);
      }
    }
    return located;
  }

  /**
   * The checkout of a repository as it is on main: its path and the fetched ref of its default branch, with no worktree
   * and no run. A fetch that fails (the code host or the network) throws.
   */
  async mainOf(name: string, owner: string | null): Promise<{ path: string; ref: string }> {
    const { located, hosts } = await this.locate({ name, path: '' }, owner);
    return {
      path: located.path,
      ref: await storedBase(
        located.path,
        located.name,
        await this.origins.originOf(located.name),
        null,
        hosts,
        'prepare',
      ),
    };
  }

  /** The checked checkout of `checkout.name` and the hosts its fetch uses: the one start of every use of a checkout. */
  private async locate(checkout: { name: string; path: string }, startedBy?: string | null, codeHost?: string) {
    if (!CHECKOUT_NAME.test(checkout.name)) {
      throw new SwarmloopError('checkout name is invalid');
    }
    const env = this.kernel.config.env;
    assertRepoAllowed(env.SWARMLOOP_REPOS, checkout.name);
    const located = {
      name: checkout.name,
      path: resolveCheckoutPath(root(this.kernel.config), env.CHECKOUTS_ROOT, checkout.name, checkout.path),
    };
    this.assertCheckout(located);
    await this.assertGit(located);
    const hosts = { ...env, ...(await this.registry.gitAccessFor(startedBy, codeHost)), clock: this.kernel.clock };
    return { located, hosts };
  }

  /** The base tip the run stands on: what its own change is measured from until its first move. */
  async recordTip(key: string, name: string, worktree: string): Promise<void> {
    // Bookkeeping, not a step of the run: it records no command in the trace.
    const tip = (await quietGit(worktree, ['rev-parse', 'HEAD'])).trim();
    await this.kernel.runs.recordBaseTips(key, { [name]: tip });
  }

  /** Once a worktree stands: its base tip, and whether it stands as read only. */
  private async settle(
    key: string,
    checkout: { name: string; path: string },
    worktree: string,
    scratch: boolean,
  ): Promise<void> {
    await this.recordTip(key, checkout.name, worktree);
    await this.recordScratch(worktree, scratch);
  }

  /**
   * Records on a copy whether it stands as read only: the guard puts it back on the run's branch only when the record
   * says it stood read only. A copy that is written again is discarded first, then loses the record.
   */
  async recordScratch(worktree: string, scratch: boolean): Promise<void> {
    const record = await this.recordPath(worktree);
    if (scratch) {
      writeFileSync(record, '');
      return;
    }
    await this.discard(worktree, record);
    rmSync(record, { force: true });
  }

  /**
   * The one way a copy leaves read only for a branch: a copy swarmloop recorded as read only, and that is detached, loses
   * its throwaway changes, then `switchTo` puts it on the branch, and only then the record goes. Ignored files stay. A
   * switch that fails keeps the record, so the guard retries it. A copy without the record is never touched.
   */
  async leaveScratch(worktree: string, switchTo: () => Promise<void>): Promise<void> {
    const record = await this.recordPath(worktree);
    await this.discard(worktree, record);
    await switchTo();
    rmSync(record, { force: true });
  }

  private async discard(worktree: string, record: string): Promise<void> {
    if (!existsSync(record)) {
      return;
    }
    await withWorktree(worktree, async () => {
      if ((await quietGit(worktree, ['branch', '--show-current'])).trim() !== '') {
        return;
      }
      await git(['-C', worktree, 'reset', '--hard'], undefined, { timeoutMs: GIT_LIMITS.worktree });
      await git(['-C', worktree, 'clean', '-fd'], undefined, { timeoutMs: GIT_LIMITS.worktree });
    });
  }

  private async recordPath(worktree: string): Promise<string> {
    const gitDir = (await quietGit(worktree, ['rev-parse', '--absolute-git-dir'])).trim();
    return join(gitDir, SCRATCH_RECORD);
  }

  async classified(checkout: { name: string; path: string }): Promise<CodeHostName | null> {
    const origin = await this.origins.originOf(checkout.name);
    return origin ? this.registry.forOrigin(origin) : null;
  }

  async assertGit(checkout: { name: string; path: string }): Promise<void> {
    try {
      const inside = await git(['-C', checkout.path, 'rev-parse', '--is-inside-work-tree'], undefined, {
        timeoutMs: GIT_LIMITS.query,
      });
      if (inside !== 'true') {
        throw new SwarmloopError(`${checkout.name} is not a git checkout`);
      }
    } catch (error) {
      if (error instanceof SwarmloopError) {
        throw error;
      }
      throw new SwarmloopError(`${checkout.name} is not a git checkout`);
    }
  }

  /**
   * The one place that adds a worktree. The registration is locked right away, so a `git worktree prune` that a
   * person runs in their own checkout (where the container paths do not exist) leaves it alone. Without `branch` the
   * worktree is detached at `ref`; with it the worktree is on that branch, created from `ref` when `create` is set.
   */
  async addWorktree(
    key: string,
    checkout: { name: string; path: string },
    worktree: string,
    ref: string,
    branch?: { name: string; create: boolean },
  ): Promise<void> {
    const args = !branch
      ? ['--detach', worktree, ref]
      : branch.create
        ? ['-b', branch.name, worktree, ref]
        : [worktree, branch.name];
    try {
      await git(['-C', checkout.path, 'worktree', 'add', ...args], undefined, { timeoutMs: GIT_LIMITS.worktree });
      await this.lockWorktree(key, checkout, worktree);
    } catch (error) {
      throw new SwarmloopError(`${checkout.name} worktree failed: ${gitDetail(error)}`);
    }
  }

  /**
   * Marks the registration as swarmloop's, so a prune or gc from a person's own checkout leaves it alone. It is
   * bookkeeping, not a step of the run, so it does not show as a command in the trace of the step.
   */
  async lockWorktree(key: string, checkout: { name: string; path: string }, worktree: string): Promise<void> {
    await quietGit(checkout.path, ['worktree', 'lock', '--reason', `swarmloop run ${key}`, worktree]);
  }

  /** Drops the registration of a worktree whose directory is gone, so the path can be added again. */
  async forgetWorktree(checkout: { name: string; path: string }, worktree: string): Promise<void> {
    try {
      await git(['-C', checkout.path, 'worktree', 'unlock', worktree], undefined, { timeoutMs: GIT_LIMITS.worktree });
    } catch (error) {
      if (!gitDetail(error).includes('not locked')) {
        throw new SwarmloopError(`${checkout.name} worktree failed: ${gitDetail(error)}`);
      }
    }
    await git(['-C', checkout.path, 'worktree', 'prune'], undefined, { timeoutMs: GIT_LIMITS.worktree });
  }

  /** The one place that removes a worktree: unlock first, then remove. Ignored files such as installed dependencies go with it. */
  async removeWorktree(checkout: { name: string; path: string }, worktree: string): Promise<void> {
    try {
      await git(['-C', checkout.path, 'worktree', 'unlock', worktree], undefined, { timeoutMs: GIT_LIMITS.worktree });
    } catch (error) {
      if (!gitDetail(error).includes('not locked')) {
        throw new SwarmloopError(`${checkout.name} worktree failed: ${gitDetail(error)}`);
      }
    }
    try {
      await git(['-C', checkout.path, 'worktree', 'remove', '--force', worktree], undefined, {
        timeoutMs: GIT_LIMITS.worktree,
      });
    } catch (error) {
      throw new SwarmloopError(`${checkout.name} worktree failed: ${gitDetail(error)}`);
    }
  }

  async registered(checkout: { name: string; path: string }, worktree: string): Promise<boolean> {
    try {
      const listed = await git(['-C', checkout.path, 'worktree', 'list', '--porcelain'], undefined, {
        timeoutMs: GIT_LIMITS.worktree,
      });
      return listsWorktree(listed, worktree);
    } catch (error) {
      throw new SwarmloopError(`${checkout.name} is not a git checkout: ${gitDetail(error)}`);
    }
  }

  /** Moves a worktree to `ref`. A scratch copy is detached there even at the same commit, and a dirty one stays. */
  private async align(
    checkout: { name: string; path: string },
    worktree: string,
    ref: string,
    scratch: boolean,
  ): Promise<void> {
    const head = await git(['-C', worktree, 'rev-parse', 'HEAD'], undefined, { timeoutMs: GIT_LIMITS.query });
    const target = await git(['-C', checkout.path, 'rev-parse', ref], undefined, { timeoutMs: GIT_LIMITS.query });
    if (head === target && !scratch) {
      return;
    }
    const dirty = await git(['-C', worktree, 'status', '--porcelain'], undefined, { timeoutMs: GIT_LIMITS.status });
    if (dirty) {
      if (scratch) {
        return;
      }
      throw new SwarmloopError(`${checkout.name} worktree is dirty`);
    }
    try {
      await git(['-C', worktree, 'checkout', '--detach', ref], undefined, { timeoutMs: GIT_LIMITS.worktree });
    } catch (error) {
      throw new SwarmloopError(`${checkout.name} worktree is not ${ref}: ${gitDetail(error)}`);
    }
  }

  assertCheckout(checkout: { name: string; path: string }): void {
    if (!isAbsolute(checkout.path) || !isDirectory(checkout.path)) {
      throw new SwarmloopError(`${checkout.name} is not a git checkout`);
    }
  }
}

/** True for an existing directory; a path that cannot be read is none. */
function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

export function leftoverOnly(worktree: string): boolean {
  return readdirSync(worktree).every((entry) => entry === '.git');
}

function listsWorktree(porcelain: string, worktree: string): boolean {
  const real = realpathSync(worktree);
  return porcelain.split('\n').some((line) => {
    if (!line.startsWith('worktree ')) {
      return false;
    }
    const listed = line.slice('worktree '.length);
    return existsSync(listed) && realpathSync(listed) === real;
  });
}
