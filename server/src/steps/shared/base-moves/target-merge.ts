import { Injectable } from '@nestjs/common';
import { existsSync } from 'fs';
import { AppConfig } from '../../../config/env/env';
import { worktreePath } from '../../../git/repo-names';
import { worktreeConflicts } from '../../../git/merge-tree';
import { storedBase } from '../../../git/rebase';
import { withWorktree } from '../../../git/worktree-lock';
import { CheckoutRepository } from '../../../history/accounts/checkout.repository';
import type { RunEntity } from '../../../history/entities';
import { root } from '../../../history/files/run-paths';
import { RebasedPublisher } from '../publishing/rebased-publisher';
import { haltSignal } from '../../../core/runtime/halt-scope';

/** A repository whose work does not merge into its target: the target ref and the files git cannot merge. */
interface TargetConflict {
  repo: string;
  base: string;
  files: string[];
}

/** A repository whose target could not be read, and why. */
interface TargetUnchecked {
  repo: string;
  reason: string;
}

/**
 * Whether the work of a run merges into the branch it targets. The target is the one RunRebase moves onto: the prompt's
 * `branch:` line (the epic's branch for a subtask), else main or master. A target that cannot be read leaves its
 * repository unchecked, with the reason.
 */
@Injectable()
export class TargetMerge {
  constructor(
    private readonly config: AppConfig,
    private readonly checkouts: CheckoutRepository,
    private readonly publisher: RebasedPublisher,
  ) {}

  async read(run: RunEntity, repos: string[]): Promise<{ conflicts: TargetConflict[]; unchecked: TargetUnchecked[] }> {
    const conflicts: TargetConflict[] = [];
    const unchecked: TargetUnchecked[] = [];
    for (const repo of await this.publisher.written(run, repos)) {
      const cwd = worktreePath(root(this.config), run.key, repo);
      if (!existsSync(cwd)) {
        continue;
      }
      await withWorktree(cwd, async () => {
        const origin = await this.checkouts.originOf(repo);
        if (!origin) {
          unchecked.push({ repo, reason: 'it has no origin' });
          return;
        }
        try {
          const hosts = await this.publisher.hostsFor(run);
          const base = await storedBase(cwd, repo, origin, run.prompt, hosts, 'rebase');
          const files = await worktreeConflicts(cwd, base);
          if (files.length > 0) {
            conflicts.push({ repo, base, files });
          }
        } catch (error) {
          haltSignal()?.throwIfAborted();
          unchecked.push({ repo, reason: error instanceof Error ? error.message : String(error) });
        }
      });
    }
    return { conflicts, unchecked };
  }
}
