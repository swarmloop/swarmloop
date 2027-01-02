import { Injectable } from '@nestjs/common';
import type { Subtask } from '../../../contract/steps/subtask';
import type { RunEntity } from '../../../history/entities';
import { FetchFailed } from '../../../core/errors/swarmloop-error';
import { readOnce } from '../../../core/runtime/concurrency/read-once';
import { outsideHaltScope } from '../../../core/runtime/halt-scope';
import { MergeLanding, type Landing, type LandingQueue } from '../../shared/publishing/merge-landing';
import { RepositoryAccess } from '../../shared/git-work/repository-access';
import { RepositoryHost } from '../../shared/git-work/repository-host';
import { RunNames } from '../../shared/reports/run-names';
import { SubtaskOps } from '../../shared/subtasks/subtask-ops';
import { SplitRebase } from './rebase';

const MOVED_NOTE = 'rebased onto the epic: the feature branch moved on';
const READ_ONLY_NOTE = 'the request stays open: its repository is read only, so it is not merged into the epic';

interface MergeOutcome {
  tasks: Subtask[];
  /** Why the host refused a merge for a reason other than a conflict. It blocks the parent. */
  refusal: string | null;
  /** Why a green task's branch could not be fetched to place it on the feature branch. It is a wait with a next try, never a refusal. */
  unfetched: string | null;
  /** What the worktree of the parent kept when it could not follow the feature branch: both heads. The merges stand. */
  unmoved: string | null;
}

/**
 * The merge queue of a pass: the green tasks merge into the feature branch one at a time, in task order. A merge
 * request never names its target here: it merges into the branch it was opened against, which is the feature branch
 * for every subtask. A green task lands as its own gates judged it when the host merges it, and is rebased only when
 * the host reads its request as behind or conflicting or refuses its merge as a conflict. After a merge every task
 * that conflicts, or waits, is moved. The epic's own gates judge the tasks together before the epic lands.
 */
@Injectable()
export class SplitMerge {
  constructor(
    private readonly subtasks: SubtaskOps,
    private readonly landing: MergeLanding,
    private readonly host: RepositoryHost,
    private readonly rebases: SplitRebase,
    private readonly names: RunNames,
    private readonly access: RepositoryAccess,
  ) {}

  async run(parent: RunEntity, tasks: Subtask[]): Promise<MergeOutcome> {
    let current = tasks;
    const unmoved: string[] = [];
    // The parent's learned rules name every subtask's merge title: one read for the pass, sent at its first merge.
    const parentRules = readOnce(() => this.names.learnedRules(parent));
    // A part reads the access of its epic's backlog, the one the parent reads: the pass reads it once, when a part has a request.
    const parentReadOnly = readOnce(() => this.access.readOnly(parent));
    const replace = (next: Subtask) => current.map((item) => (item.id === next.id ? next : item));
    const outcome = (stop: Pick<MergeOutcome, 'refusal' | 'unfetched'>): MergeOutcome => ({
      tasks: current,
      ...stop,
      unmoved: unmoved.length > 0 ? unmoved.join('; ') : null,
    });
    for (const queued of tasks.filter((item) => item.status === 'green')) {
      const task = current.find((item) => item.id === queued.id) ?? queued;
      if (task.status !== 'green') continue;
      const child = await this.subtasks.find(parent, task.id);
      const found = child ? await this.subtasks.mergeRequests(child) : [];
      if (!child || found.length === 0) continue;
      // A request in a repository marked read only after the part published it stays open and is not merged.
      const readOnly = await parentReadOnly();
      const requests = found.filter((request) => !readOnly.includes(request.repo));
      if (requests.length === 0) {
        // Nothing of the part is merged here: its request stays open and its branch is kept, and the part is merged with what it already merged.
        const kept = { ...task, status: 'merged' as const, merged: task.merged ?? {}, note: READ_ONLY_NOTE };
        await this.subtasks.recordMerged(parent, child, { requests: found, readOnly });
        current = replace(kept);
        continue;
      }
      const branch = await this.subtasks.branchOf(child);
      let landing: Landing;
      try {
        landing = await this.landing.land({
          hostRun: parent,
          run: child,
          learned: parentRules,
          title: task.title,
          requests: requests.map((request) => ({ ...request, branch })),
          merged: task.merged ?? {},
          queue: this.queueOf(child),
        });
      } catch (error) {
        if (!(error instanceof FetchFailed)) throw error;
        return outcome({ refusal: null, unfetched: `subtask ${task.id} was not merged: ${error.message}` });
      }
      if (landing.kind === 'merged') {
        const done = { ...task, status: 'merged' as const, merged: landing.merged, note: undefined };
        await this.subtasks.recordMerged(parent, child, { requests: found, readOnly });
        // The cleanup of the merged branch is not cut by a halt: it runs once the merge is recorded.
        for (const request of requests) {
          await outsideHaltScope(() => this.host.deleteBranch(parent, request.project, branch));
        }
        const kept = await this.subtasks.fastForward(parent);
        if (kept) unmoved.push(kept);
        current = await this.rebases.afterMerge(
          parent,
          replace(done),
          done,
          Object.values(landing.merged).at(-1) ?? '',
        );
        continue;
      }
      const { holds } = landing;
      const held = { ...task, merged: landing.merged };
      const words = `subtask ${task.id} was not merged: ${holds.map((hold) => hold.note).join('; ')}`;
      if (holds.some((hold) => hold.kind === 'refused' || hold.kind === 'person')) {
        current = replace(held);
        return outcome({ refusal: words, unfetched: null });
      }
      if (holds.some((hold) => hold.kind === 'rebased')) {
        current = replace({ ...held, status: 'running', note: MOVED_NOTE });
        continue;
      }
      current = replace(held);
      return outcome({ refusal: null, unfetched: words });
    }
    return outcome({ refusal: null, unfetched: null });
  }

  /** The queue of the feature branch: the landing rebases a task only on the host's own reading of its request. */
  private queueOf(child: RunEntity): LandingQueue {
    return {
      target: () => ({ kind: 'branch' }),
      rebase: async () => {
        const sent = await this.subtasks.rebase(child, { note: MOVED_NOTE });
        return sent ? { sent: true, note: MOVED_NOTE } : { sent: false, note: 'waits to be rebased onto the epic' };
      },
      refused: () => Promise.resolve(),
      // The landing hands back every commit it made, and the pass keeps them on the task.
      landed: () => Promise.resolve(),
    };
  }
}
