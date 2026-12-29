import { Injectable } from '@nestjs/common';
import type { RunEntity } from '../../../history/entities';
import { FetchFailed, MergeConflict, SwarmloopError } from '../../../core/errors/swarmloop-error';
import { decideMerge, type MergeFacts, type MergeTarget } from './merge-rules';
import { MergedFilesRecord } from './merged-files-record';
import { RepositoryHost } from '../git-work/repository-host';
import { RunNames } from '../reports/run-names';
import type { LearnedRules } from '../../../git/naming/learned-rules';
import { readOnce } from '../../../core/runtime/concurrency/read-once';

/** One merge request of an item, with the branch of the run in its repository. */
interface LandingRequest {
  repo: string;
  project: string;
  iid: number;
  branch: string;
}

/** What a queue gives the landing for its target branch: its readings and the writes that belong to the queue. */
export interface LandingQueue {
  target(repo: string): MergeTarget;
  /** Asks for a rebase of the run. Sent false: nothing new was sent, a wait with the note. */
  rebase(request: LandingRequest, head: string): Promise<{ sent: boolean; note: string }>;
  /** The host refused the merge of this head. */
  refused(request: LandingRequest, head: string, message: string): Promise<void>;
  /** Keeps the commit of a repository at once. */
  landed(repo: string, sha: string): Promise<void>;
}

export interface LandingItem {
  /** The run whose host and title format are used: the parent for a child, the run itself for a backlog task. */
  hostRun: Parameters<RepositoryHost['merge']>[0];
  /** The run whose requests merge; its worktrees and its recorded base tips give the files. */
  run: RunEntity;
  title: string;
  /** Every request of the item, the merged ones included: a merged one gives the head to read the files from. */
  requests: LandingRequest[];
  /** What is already merged, by repository. */
  merged: Record<string, string>;
  /**
   * The learned rules of the host run, which name the merge title. A caller that offers many items of one host run passes one
   * read shared by all of them; by default the host run's rules are read at the first merge of the item, and never for a hold.
   */
  learned?: () => Promise<LearnedRules[]>;
  queue: LandingQueue;
}

interface Hold {
  repo: string;
  kind: 'wait' | 'person' | 'rebased' | 'refused';
  note: string;
}

export type Landing =
  { kind: 'merged'; merged: Record<string, string> } | { kind: 'held'; merged: Record<string, string>; holds: Hold[] };

type Step = { sha: string; head: string } | { hold: Omit<Hold, 'repo'> };

/**
 * The one place that merges a request. Both queues, the epic's split pass and the backlog's merge into main, offer
 * their items to it.
 *
 * Queue order, one rule per target branch: ready items are offered in queue order, and the first ready item that comes
 * back held with a 'wait', 'person' or 'refused' hold holds every later ready item of the same target branch for that
 * pass. An item that comes back 'rebased' runs again, so it is no longer ready and holds nothing. An item that is not
 * ready never holds.
 */
@Injectable()
export class MergeLanding {
  constructor(
    private readonly host: RepositoryHost,
    private readonly files: MergedFilesRecord,
    private readonly names: RunNames,
  ) {}

  /**
   * Merges the requests of an item that are not merged yet, in order. A request held for a wait or a person does not stop
   * the others; a rebase that was sent does. The files of the merge are recorded before it returns merged: the run's
   * change up to the head each request merged with, which the host reports for a request merged in an earlier pass.
   */
  async land(item: LandingItem): Promise<Landing> {
    const merged = { ...item.merged };
    const heads: Record<string, string> = {};
    const holds: Hold[] = [];
    // The learned rules are read once for the item, at its first merge, and every request of it is named by them.
    const learned = readOnce(item.learned ?? (() => this.names.learnedRules(item.hostRun)));
    for (const request of item.requests) {
      if (request.repo in merged) continue;
      const step = await this.landOne(item, request, learned);
      if ('sha' in step) {
        merged[request.repo] = step.sha;
        heads[request.repo] = step.head;
        await item.queue.landed(request.repo, step.sha);
        continue;
      }
      holds.push({ repo: request.repo, ...step.hold });
      if (step.hold.kind === 'rebased') break;
    }
    if (item.requests.every((request) => request.repo in merged)) {
      await this.recordFiles(item.hostRun, item.run, Object.keys(merged), item.requests, heads);
      return { kind: 'merged', merged };
    }
    return { kind: 'held', merged, holds };
  }

  /** Records the files of a merge the host already made, from the head the host reports for each of its requests. */
  async adopt(run: RunEntity, merged: Record<string, string>, requests: LandingRequest[]): Promise<void> {
    await this.recordFiles(run, run, Object.keys(merged), requests, {});
  }

  /** Records the files of the repositories; a head this pass did not see comes from the host, a repository with no request has none. */
  private async recordFiles(
    hostRun: LandingItem['hostRun'],
    run: RunEntity,
    repos: string[],
    requests: LandingRequest[],
    heads: Record<string, string>,
  ): Promise<void> {
    await this.files.record(run, repos, (repo) => {
      const seen = heads[repo];
      if (seen !== undefined) return Promise.resolve(seen);
      const request = requests.find((found) => found.repo === repo);
      if (!request) {
        return Promise.reject(new SwarmloopError(`no merge request of ${run.key} in ${repo} to read its head from`));
      }
      return this.host.requestHead(hostRun, request);
    });
  }

  private async landOne(
    item: LandingItem,
    request: LandingRequest,
    learned: () => Promise<LearnedRules[]>,
  ): Promise<Step> {
    const { queue } = item;
    const gate = await this.host.gate(item.hostRun, request, request.branch);
    const facts: MergeFacts = {
      gate,
      repository: request.repo,
      target: queue.target(request.repo),
    };
    const decision = decideMerge(facts);
    if (decision.kind === 'rebase') return this.rebase(item, request, gate.head);
    if (decision.kind === 'merged') return { sha: decision.sha, head: gate.head };
    if (decision.kind === 'merge') return this.merge(item, request, decision.head, learned);
    return { hold: decision };
  }

  /** Asks for the rebase of a request that is behind; what the queue answers is a rebased hold or a wait. */
  private async rebase(item: LandingItem, request: LandingRequest, head: string): Promise<Step> {
    const sent = await item.queue.rebase(request, head);
    return { hold: { kind: sent.sent ? 'rebased' : 'wait', note: sent.note } };
  }

  /** Merges with the head as guard. A conflict is a request that is behind; a refusal of the host is held and told to the queue. */
  private async merge(
    item: LandingItem,
    request: LandingRequest,
    head: string,
    learned: () => Promise<LearnedRules[]>,
  ): Promise<Step> {
    try {
      const rules = await learned();
      return { sha: await this.host.merge(item.hostRun, request.repo, item.title, request, head, rules), head };
    } catch (error) {
      if (error instanceof MergeConflict) return this.rebase(item, request, head);
      if (!(error instanceof FetchFailed)) throw error;
      await item.queue.refused(request, head, error.message);
      return { hold: { kind: 'refused', note: `merge refused by the host: ${error.message}` } };
    }
  }
}
