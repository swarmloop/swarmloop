import { Injectable } from '@nestjs/common';
import { noteChanged } from '../../../../core/runtime/operation';
import { BacklogRepository, type BacklogTaskRecord } from '../../../../history/backlog/backlog.repository';
import { MERGE_REQUEST } from '../../../../history/documents/merge-request-blocks';
import type { RunEntity } from '../../../../history/entities';
import { RunRepository } from '../../../../history/runs/run.repository';
import { MergeLanding } from '../../../../steps/shared/publishing/merge-landing';
import { MergeOutcomeRecord, type OutcomeFacts } from '../../../../steps/shared/publishing/merge-outcome';
import { RepositoryHost } from '../../../../steps/shared/git-work/repository-host';
import { RepositoryOrigins } from '../../../../steps/shared/git-work/repository-origins';
import { mergedOf } from '../../../../steps/shared/subtasks/subtask-status';
import { parseMergeRequests } from '../../../../steps/merge-request/record';
import { ARTIFACTS } from '../../../../steps/contract/artifacts';
import { parsePipelineRefs } from '../../../../steps/pipeline/report/report';
import { BacklogEvents } from '../../events';
import { mainWaitFor, readMains } from '../readings';
import { tryNote } from '../try-note';
import { CLOSED_NOTE } from '../../../../steps/shared/publishing/merge-rules';
import type { MainReading } from '../../scheduling/task-readiness';
import type { PassRun } from '../../scheduling/tick/pass-runs';
import type { PassState } from '../../scheduling/tick/pass-state';
import { BacklogRebase } from './rebase';
import { NO_REQUEST_NOTE, asksChange, branchOf, changes, publishedBy, unmerged, type Backlog } from './task-branch';

/** How a task's pass ended: merged whole, its run asked to rebase, or held. */
type Settled = 'merged' | 'rebased' | 'held';

/**
 * Follows the done runs of the backlogs' tasks to main, as the queue runner does: reads each merge request's gate,
 * merges through the one landing or says what holds it. A task's merged commit is kept per repository as soon as it is merged.
 */
@Injectable()
export class BacklogMerge {
  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly runs: RunRepository,
    private readonly origins: RepositoryOrigins,
    private readonly host: RepositoryHost,
    private readonly rebases: BacklogRebase,
    private readonly events: BacklogEvents,
    private readonly landing: MergeLanding,
    private readonly outcomes: MergeOutcomeRecord,
  ) {}

  /**
   * One pass over every task with a run key of the backlogs that are not paused, from the runs and documents the pass
   * read. `mains` is the tick's cache of repository mains. The flag of the backlogs that have something to do is read
   * once before the first change, and a backlog that is paused then changes no more.
   */
  async run(state: PassState, mains: Map<string, MainReading>): Promise<void> {
    const backlogs = state.backlogs().filter((found) => !found.paused);
    const waiting = new Map(
      backlogs.map((backlog) => [backlog.id as number, this.waiting(state, backlog.id as number)]),
    );
    // The whole rows of the runs that ask for a change are one read: the landing and the rebase take them whole.
    const keys = [...waiting.values()].flatMap((tasks) =>
      tasks.filter((task) => task.asks).map(({ record }) => record.runKey as string),
    );
    const rows = new Map((keys.length > 0 ? await this.runs.listByKeys(keys) : []).map((row) => [row.key, row]));
    for (const backlog of backlogs) {
      const id = backlog.id as number;
      // The repositories an earlier task still has to merge into, by the slug of that task.
      const held = new Map<string, string>();
      let opened = false;
      for (const { record, run, asks } of waiting.get(id) ?? []) {
        if (!asks) {
          // A run that waits on its merge with nothing to say still holds the repositories it has to merge into.
          if (branchOf(run) === 'merge') this.hold(held, record, unmerged(record, run, state, backlog.readOnly));
          continue;
        }
        const row = rows.get(record.runKey as string);
        if (!row) continue;
        // The flag is read right before the first change to the backlog, so a pause that lands during an earlier backlog's merge is seen.
        if (!opened && !(await this.backlogs.isOpen(id))) break;
        opened = true;
        await this.follow(backlog, record, row, state, mains, held);
      }
    }
  }

  /** The repositories the task still has to merge into are held for the task: a later task of the same repository waits for it. */
  private hold(held: Map<string, string>, task: BacklogTaskRecord, repositories: string[]): void {
    for (const repo of repositories) if (!held.has(repo)) held.set(repo, task.slug);
  }

  /** The tasks of a backlog, in plan order, that the pass looks at: those with a run it read and a repository still to merge into. */
  private waiting(state: PassState, backlogId: number): { record: BacklogTaskRecord; run: PassRun; asks: boolean }[] {
    const runs = state.runsOf(backlogId);
    return state.tasksOf(backlogId).flatMap((record) => {
      if (record.runKey === null || record.status === 'skipped') return [];
      if (record.repositories.every((repo) => repo in record.merged)) return [];
      const run = runs.runOf(record.runKey);
      return run ? [{ record, run, asks: asksChange(record, run, state) }] : [];
    });
  }

  private async follow(
    backlog: Backlog,
    task: BacklogTaskRecord,
    run: RunEntity,
    state: PassState,
    mains: Map<string, MainReading>,
    held: Map<string, string>,
  ): Promise<void> {
    try {
      const branch = branchOf(run);
      if (branch === 'adopt') await this.adopt(task, run, state);
      else if (branch === 'close') await this.save(state, task, { note: CLOSED_NOTE });
      else if (branch === 'clear') await this.save(state, task, { note: '' });
      else await this.merge(backlog, task, run, state, mains, held);
    } catch (error) {
      await this.save(state, task, { note: tryNote(error) });
    }
  }

  /** A run MergeWatch saw merged: the task is merged with the commits of the run's outcome. */
  private async adopt(task: BacklogTaskRecord, run: RunEntity, state: PassState): Promise<void> {
    const origins = await Promise.all(
      task.repositories.map(async (repo) => ({ repo, project: (await this.origins.of(repo)).project })),
    );
    const commits = mergedOf(run, origins) ?? {};
    const merged = { ...task.merged };
    for (const repo of task.repositories) {
      if (repo in commits) {
        merged[repo] = commits[repo];
        noteChanged(repo);
      }
    }
    const body = state.bodyOf(run.key, MERGE_REQUEST) ?? '';
    await this.landing.adopt(run, merged, (await this.requestsOf(run, body, Object.keys(merged), state)).requests);
    await this.save(state, task, { status: 'merged', merged, note: '' });
    await this.events.taskMerged(task.backlogId, task.slug);
  }

  /** Merges what the task can; a task that does not reach its main holds the repositories it still has to merge into. */
  private async merge(
    backlog: Backlog,
    task: BacklogTaskRecord,
    run: RunEntity,
    state: PassState,
    mains: Map<string, MainReading>,
    held: Map<string, string>,
  ): Promise<void> {
    const body = state.bodyOf(run.key, MERGE_REQUEST);
    const published = publishedBy(task, run, state);
    const publishing = published.filter((entry) => !backlog.readOnly.includes(entry.repo));
    if (published.length > 0 && publishing.length === 0) {
      await this.mergeReadOnly(state, task, run, backlog.readOnly);
      return;
    }
    const repositories = unmerged(task, run, state, backlog.readOnly);
    // What the task has merged so far in this pass, kept up to date by the landing, also when the pass ends on an error.
    const progress = { merged: task.merged };
    let settled: Settled = 'held';
    try {
      settled = await this.settle(
        backlog,
        task,
        run,
        { body, repositories, publishes: publishing.length > 0, progress },
        state,
        mains,
        held,
      );
    } finally {
      if (settled === 'held') {
        this.hold(
          held,
          task,
          repositories.filter((repo) => !(repo in progress.merged)),
        );
      }
    }
  }

  /**
   * A run whose every published repository is read only now has nothing left to merge: its requests stay open and
   * unmerged, and the task is merged with what it merged.
   */
  private async mergeReadOnly(
    state: PassState,
    task: BacklogTaskRecord,
    run: RunEntity,
    readOnly: string[],
  ): Promise<void> {
    const first = task.status !== 'merged';
    await this.outcomes.record(run, () => Promise.resolve(this.outcomeFacts(run, state, readOnly)));
    await this.save(state, task, { status: 'merged', note: '' });
    if (first) await this.events.taskMerged(task.backlogId, task.slug);
  }

  private async settle(
    backlog: Backlog,
    task: BacklogTaskRecord,
    run: RunEntity,
    {
      body,
      repositories,
      publishes,
      progress,
    }: {
      body: string | null;
      repositories: string[];
      publishes: boolean;
      progress: { merged: Record<string, string> };
    },
    state: PassState,
    mains: Map<string, MainReading>,
    held: Map<string, string>,
  ): Promise<Settled> {
    if (!body || !publishes) {
      await this.save(state, task, { note: NO_REQUEST_NOTE });
      return 'held';
    }
    const earlier = repositories.map((repo) => held.get(repo)).find((slug) => slug !== undefined);
    if (earlier !== undefined) {
      await this.save(state, task, { note: `waits for ${earlier} to merge first` });
      return 'held';
    }
    const { requests, notes } = await this.requestsOf(run, body, repositories, state);
    if (requests.length === 0 && notes.length > 0) {
      await this.save(state, task, { note: notes.join('; ') });
      return 'held';
    }
    await readMains(
      this.host,
      requests.map((request) => request.repo),
      backlog.owner,
      mains,
    );
    // The requests merged in an earlier pass go along: the landing reads the head of each to record the files.
    const earlierRequests = (await this.requestsOf(run, body, Object.keys(task.merged), state)).requests;
    let current = task;
    const landing = await this.landing.land({
      hostRun: run,
      run,
      title: task.title,
      requests: [...earlierRequests, ...requests],
      merged: task.merged,
      queue: {
        target: (repo) => ({
          kind: 'main',
          mode: backlog.mergeMode,
          manual: task.manual,
          mergeOk: task.mergeOk,
          mainWait: mainWaitFor(repo, mains.get(repo), task.fixesMain === repo),
        }),
        rebase: (request, head) => this.rebases.rebase(backlog, task, run, request, head, mains),
        refused: async (request, head, message) => {
          await this.events.mergeRefused(backlog.id as number, {
            task: task.slug,
            repository: request.repo,
            head,
            message,
          });
        },
        landed: async (repo, sha) => {
          noteChanged(repo);
          const merged = { ...current.merged, [repo]: sha };
          // The commit that completes the task is kept in memory: it is saved with the merged status once the landing has stored the merged files.
          const completes = repositories.every((name) => name in merged);
          current = completes ? { ...current, merged } : await this.save(state, current, { merged });
          progress.merged = current.merged;
          mains.set(repo, { state: 'pending' });
        },
      },
    });
    if (landing.kind === 'merged' && notes.length === 0) {
      // The run reads merged in the same pass as its task; a host or a write that fails leaves it to the merge watch.
      await this.outcomes.record(run, () => Promise.resolve(this.outcomeFacts(run, state, backlog.readOnly)));
      await this.save(state, current, { merged: landing.merged, status: 'merged', note: '' });
      await this.events.taskMerged(task.backlogId, task.slug);
      return 'merged';
    }
    const holds = landing.kind === 'held' ? landing.holds : [];
    await this.save(state, current, {
      merged: landing.merged,
      note: [...holds.map((hold) => hold.note), ...notes].join('; '),
    });
    // A task that sent its run a rebase is running again and holds nothing.
    return holds.some((hold) => hold.kind === 'rebased') ? 'rebased' : 'held';
  }

  /** What the run's outcome is read from, in the bodies the pass already holds. */
  private outcomeFacts(run: RunEntity, state: PassState, readOnly: string[]): OutcomeFacts {
    const body = state.bodyOf(run.key, MERGE_REQUEST);
    return {
      records: body ? parseMergeRequests(body) : null,
      delivery: state.bodyOf(run.key, ARTIFACTS.delivery.kind) ?? null,
      readOnly,
    };
  }

  /** The requests of the run in the repositories still to merge, and the notes of those it cannot merge yet. */
  private async requestsOf(run: RunEntity, body: string, repositories: string[], state: PassState) {
    const refs = parsePipelineRefs(state.bodyOf(run.key, ARTIFACTS.pipelineRef.kind) ?? '');
    const lines = parseMergeRequests(body);
    const requests: { repo: string; project: string; iid: number; branch: string }[] = [];
    const notes: string[] = [];
    for (const repo of repositories) {
      const { project } = await this.origins.of(repo);
      const line = lines.find((found) => found.project === project);
      const branch = refs.find((ref) => ref.project === project)?.ref;
      if (!line) notes.push(`no merge request for ${repo}; needs a person`);
      else if (!branch) notes.push(`waits for the branch of ${repo} to be known`);
      else requests.push({ repo, project, iid: line.iid, branch });
    }
    return { requests, notes };
  }

  /** Stores what changed on a task, puts it in the pass state and marks its backlog changed; the task as stored. */
  private async save(
    state: PassState,
    task: BacklogTaskRecord,
    patch: Partial<BacklogTaskRecord>,
  ): Promise<BacklogTaskRecord> {
    if (!changes(task, patch)) return task;
    const saved = await this.backlogs.saveTask({ ...task, ...patch });
    state.saved(saved);
    state.changed(saved.backlogId);
    return saved;
  }
}
