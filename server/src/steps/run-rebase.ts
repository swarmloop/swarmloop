import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AppConfig } from '../config/env/env';
import { Clock } from '../core/clock';
import type { SandboxMount } from '../core/files/sandbox-mount';
import type { RunEntity } from '../history/entities';
import { CheckoutRepository } from '../history/accounts/checkout.repository';
import { RunRepository } from '../history/runs/run.repository';
import { DocumentRepository } from '../history/documents/document.repository';
import { FlowRepository } from '../history/documents/flow.repository';
import { root } from '../history/files/run-paths';
import { RunNames } from './shared/reports/run-names';
import { RunAuthor } from './shared/reports/run-author';
import { completeRebase, rebaseFeatureRepos } from '../git/rebase';
import { hostConflictMarker } from './shared/git-work/host-conflict-marker';
import { git, type CommitAuthor } from '../git/git';
import { withWorktrees } from '../git/worktree-lock';
import { isSubtask, isEpic } from '../contract/steps/subtask';
import { isHostOutage, SwarmloopError } from '../core/errors/swarmloop-error';
import { mountsForStep, repoNames, worktreePath } from '../git/repo-names';
import { ARTIFACTS } from './contract/artifacts';
import { ERROR_CODES } from '../contract/reasons/error-codes';
import { storedState, writeRunState } from '../history/run-state';
import { blockedOnPerson, waitsOnLimit } from '../contract/states/waits';
import { MergeRequestDrafts } from './merge-request/draft';
import { runJournal } from './shared/publishing/rebase-journal';
import type { RebaseJournal } from '../git/rebase';
import { CodeHostRegistry } from '../integrations/code-host/code-host.registry';
import { actionsFor } from '../contract/commands/run-actions';
import { takesMain, takesMainOf } from './shared/epics/epic-between-passes';
import { RebasedPublisher } from './shared/publishing/rebased-publisher';
import type { RebaseStop } from '../git/rebase/types';
import { BaseTips } from './shared/prompts/base-tips';
import { stampGate, worktreesFingerprint } from './shared/visits/gate';
import { RunMoves } from './shared/base-moves/run-moves';
import { runBusy } from '../history/commands/run-busy';
import { REVIEW_STEPS, stepsOf, type PhaseName } from '../contract/steps/steps';

/** The steps a run is at once its review has passed. */
const PAST_REVIEW: readonly string[] = ['commit', 'merge-request', 'pipeline'];

export abstract class RunRebaseEnvironment {
  abstract refreshAfterRebase(
    run: RunEntity,
    mounts: SandboxMount[],
    bases: ReadonlyMap<string, string>,
  ): Promise<void>;
}

@Injectable()
export class RunRebase {
  private readonly tips: BaseTips;

  constructor(
    private readonly runs: RunRepository,
    private readonly documents: DocumentRepository,
    private readonly flows: FlowRepository,
    private readonly config: AppConfig,
    private readonly clock: Clock,
    private readonly environments: RunRebaseEnvironment,
    private readonly drafts: MergeRequestDrafts,
    private readonly registry: CodeHostRegistry,
    private readonly names: RunNames,
    private readonly author: RunAuthor,
    private readonly publisher: RebasedPublisher,
    private readonly checkouts: CheckoutRepository,
    private readonly moves: RunMoves,
  ) {
    this.tips = new BaseTips(runs, documents);
  }

  /**
   * A reconciler resume of an unfinished journal is not a new command: it does not raise the generation. `byParent`
   * is the parent of a subtask moving it onto the feature branch. A move is in flight until it ends, and no step of the
   * run starts meanwhile; a run whose step runs is never moved by its parent, its move waits as its pending rebase.
   * A run that waits on a limit is moved and left waiting (`stay`): only a person's Resume, Replay or Skip lifts it.
   * A subtask that waits on a question or a sibling (`keepsWait`) is moved and left waiting the same way.
   * Any other waiting run goes on instead: the move gave it a new tree, so what it waited on is judged again on it.
   * `byMain` is the machine bringing a new green main into an epic that waits between passes or on questions. A clean
   * Rebase of an epic, a main move included, publishes the rebased branch so the subtasks move onto it. A main move that conflicts goes to implement like every rebase conflict
   * (`resolve`): the conflict agent resolves it, and the end of its round moves the subtasks.
   */
  rebase(
    key: string,
    resume = false,
    byParent = false,
    byMain = false,
    keepsWait = false,
    hostConflict: string | null = null,
  ): Promise<'resume' | 'start' | 'stay' | 'resolve'> {
    return this.moves.track(key, this.move(key, resume, byParent, byMain, keepsWait, hostConflict));
  }

  private async move(
    key: string,
    resume: boolean,
    byParent: boolean,
    byMain: boolean,
    keepsWait: boolean,
    hostConflict: string | null,
  ): Promise<'resume' | 'start' | 'stay' | 'resolve'> {
    const run = await this.requireRun(key);
    await this.assertOffered(run, byParent, byMain, keepsWait);
    const stays = this.staysAfterMove(run, byParent, keepsWait);
    const status = run.status;
    if (!resume) {
      await this.turnBackToDraft(run);
      await this.runs.bumpGeneration(key);
    }
    const journal = runJournal(this.documents, await this.requireRun(key));
    const bases = new Map<string, string>();
    const names = await this.writtenNames(run);
    const paths = this.worktreePaths(run, names);
    const { heads, moved, stop, author } = await withWorktrees(paths, async () => {
      const heads = hostConflict !== null ? await this.heads(run, names) : new Map<string, string>();
      try {
        const author = await this.author.of(run);
        const stop = await this.rebaseWorktrees(run, bases, journal, author, names);
        await this.environments.refreshAfterRebase(
          run,
          mountsForStep(root(this.config), run.key, names, run.targetPath),
          bases,
        );
        await this.tips.recordMoved(run, journal);
        await completeRebase(journal, run.key);
        const moved = hostConflict !== null ? await this.heads(run, names) : heads;
        return { heads, moved, stop, author };
      } catch (error) {
        if (isHostOutage(error)) throw error;
        const message = error instanceof SwarmloopError ? error.message : 'rebase failed';
        throw new ConflictException(message);
      }
    });
    if (stop.kind === 'conflict') {
      const unfinished = await this.checklistUnfinished(run);
      await this.documents.putDocument(
        run,
        ARTIFACTS.rebaseConflict.kind,
        unfinished ? 'pending-implement\n' : 'pending\n',
      );
      if (stays) return 'stay';
      await this.startAtImplement(run);
      return 'resolve';
    }
    await this.settleParkedMarker(run);
    if (byMain || isEpic(run))
      await withWorktrees(paths, async () => this.publishRebased(key, run, names, stop.leases, author));
    if (stays) return 'stay';
    if (hostConflict !== null && [...heads].every(([repo, before]) => moved.get(repo) === before)) {
      return this.handHostConflict(key, hostConflict);
    }
    if (await this.checklistUnfinished(run)) {
      return this.startAtImplement(run);
    }
    return this.afterCleanMove(key, run, status, paths);
  }

  /**
   * A move without a conflict keeps the reviews: a run that is done or past review has its review gate counted on the
   * moved head and starts at checks, so checks and CI run again. Any other run resumes where it was.
   */
  private async afterCleanMove(
    key: string,
    run: RunEntity,
    status: string,
    paths: string[],
  ): Promise<'resume' | 'start'> {
    if (status !== 'done' && !PAST_REVIEW.includes(run.currentStep)) {
      await this.endStaleWait(run);
      return 'resume';
    }
    if (status === 'done') {
      await this.documents.putDocument(await this.requireRun(key), ARTIFACTS.rebaseMergeSkip.kind, 'skip\n');
    }
    const fingerprint = await withWorktrees(paths, () => worktreesFingerprint(paths));
    await stampGate(this.documents, await this.requireRun(key), ARTIFACTS.reviewReport.kind, fingerprint);
    return this.startAtChecks(run);
  }

  /** A wait on a person judged the old tree: the run that goes on after the move is not held by it when it resumes. */
  private async endStaleWait(run: RunEntity): Promise<void> {
    const { state, reason } = storedState(run);
    if (!blockedOnPerson(state, reason)) return;
    await this.runs.change(run.key, (fresh) => {
      writeRunState(fresh, { status: 'waiting', currentStep: fresh.currentStep });
      fresh.stepStartedAt = null;
    });
  }

  /** A conflict only the code host sees goes to the implement agent, as a conflict of the move does. */
  private async handHostConflict(key: string, text: string): Promise<'resolve'> {
    const run = await this.requireRun(key);
    const said = text.trim() === '' ? 'the code host reported a conflict and gave no reason' : text;
    await this.documents.putDocument(run, ARTIFACTS.rebaseConflict.kind, hostConflictMarker(said));
    await this.startAtImplement(run);
    return 'resolve';
  }

  /** A move that ended clean leaves no conflict parked: the one the marker names was settled by the move itself. */
  private async settleParkedMarker(run: RunEntity): Promise<void> {
    const marker = await this.documents.latestBody(run.key, ARTIFACTS.rebaseConflict.kind);
    if (marker === 'pending\n' || marker === 'pending-implement\n') {
      await this.documents.putDocument(await this.requireRun(run.key), ARTIFACTS.rebaseConflict.kind, 'review\n');
    }
  }

  /**
   * A run stays as it is when it waits on a limit, which a move does not lift. A subtask its parent moves also stays
   * when it waits on a question or a sibling, or failed for a reason a check does not clear. Any other waiting run
   * goes on: its wait was a judgement of the old tree.
   */
  private staysAfterMove(run: RunEntity, byParent: boolean, keepsWait: boolean): boolean {
    const { state, reason } = storedState(run);
    if (waitsOnLimit(state, reason)) return true;
    return byParent && (keepsWait || (state === 'failed' && reason?.code !== ERROR_CODES.CHECK_FAILED));
  }

  /** A Rebase is for the states `actionsFor` offers it in, and for a blocked, failed or waiting subtask when its parent sends it. */
  private async assertOffered(run: RunEntity, byParent: boolean, byMain: boolean, keepsWait: boolean): Promise<void> {
    // A parent never moves a run whose step is under way: the step holds its tree, and the move waits as its pending rebase.
    if (byParent && this.moves.stepping(run.key)) throw runBusy(run.key, run);
    const { state, reason, outcome } = storedState(run);
    const parentMay =
      byParent &&
      isSubtask(run) &&
      (blockedOnPerson(state, reason) || state === 'failed' || (keepsWait && state === 'waiting'));
    const mainMay = byMain && (await this.takesMain(run));
    if (!parentMay && !mainMay && !actionsFor(state, reason?.code ?? null, { outcome }).includes('rebase')) {
      throw new ConflictException(`${run.key} is ${state}`);
    }
  }

  /** True when the machine's main move takes this epic now: it waits on its parts or on their questions. */
  takesMain(run: RunEntity): Promise<boolean> {
    return takesMain(this.documents, this.runs, run);
  }

  /** The keys of the epics among these that the main move takes now, the documents of all of them read once. */
  takesMainOf(epics: readonly RunEntity[]): Promise<Set<string>> {
    return takesMainOf(this.documents, this.runs, epics);
  }

  private async turnBackToDraft(run: RunEntity): Promise<void> {
    try {
      await this.drafts.backToDraft(run);
    } catch (error) {
      if (isHostOutage(error)) throw error;
      throw new ConflictException(error instanceof SwarmloopError ? error.message : 'merge request failed');
    }
  }

  /** The worktree heads of a run, as `<repo>@<sha>` sorted and joined: the tip the subtasks of an epic move onto. */
  async tipOf(key: string): Promise<string> {
    const run = await this.requireRun(key);
    const names = await this.writtenNames(run);
    const heads = await withWorktrees(this.worktreePaths(run, names), () => this.heads(run, names));
    return [...heads]
      .map(([repo, sha]) => `${repo}@${sha}`)
      .sort()
      .join(',');
  }

  /** An epic's Rebase that rebased clean puts the branch on origin before any subtask moves onto it. */
  private async publishRebased(
    key: string,
    run: RunEntity,
    names: string[],
    leases: { repo: string; tip: string | null }[],
    author: CommitAuthor | null,
  ): Promise<void> {
    await this.publisher.publishRebased(key, await this.names.branchOf(run, names), leases, () =>
      Promise.resolve(author),
    );
  }

  /** The repositories of the run that are written: a read-only one is never rebased, so it is no part of a move. */
  private async writtenNames(run: RunEntity): Promise<string[]> {
    const names = repoNames((await this.documents.latestBody(run.key, ARTIFACTS.repos.kind)) ?? '');
    return this.publisher.written(run, names);
  }

  private worktreePaths(run: RunEntity, names: string[]): string[] {
    return names.map((repo) => worktreePath(root(this.config), run.key, repo));
  }

  /** The head of every worktree of the run, before a rebase moves it. */
  private async heads(run: RunEntity, names: string[]): Promise<Map<string, string>> {
    const heads = new Map<string, string>();
    for (const repo of names) {
      heads.set(repo, await git(['-C', worktreePath(root(this.config), run.key, repo), 'rev-parse', 'HEAD']));
    }
    return heads;
  }

  /** The reviews stand after a clean move: the checks and CI run again. */
  private async startAtChecks(run: RunEntity): Promise<'start'> {
    const checks = (await this.flows.activePhases(run.id)).includes('checks');
    const from = checks ? 'checks' : 'commit';
    const phases: PhaseName[] = checks ? ['checks', 'ci'] : ['ci'];
    await this.flows.noteFlow(run.key, phases, from, 'rebase');
    await this.runs.change(run.key, (next) => {
      writeRunState(next, { status: 'waiting', currentStep: from });
      next.stepStartedAt = null;
    });
    await this.markAgain(run, from, phases);
    return 'start';
  }

  /**
   * Marks the steps a move runs again: the steps of its phases after `from`, the run's own step left out. The reviewers
   * of a code review that runs again run again with it, so their rows are marked with it.
   */
  private markAgain(run: RunEntity, from: string, phases: readonly PhaseName[]): Promise<void> {
    const steps = stepsOf(from, phases).filter((step) => step !== from);
    const reviewers = steps.includes('code-review') ? REVIEW_STEPS : [];
    return this.runs.markAgain(run, [...steps, ...reviewers]);
  }

  private async rebaseWorktrees(
    run: RunEntity,
    bases: Map<string, string>,
    journal: RebaseJournal,
    author: CommitAuthor | null,
    names: string[],
  ): Promise<RebaseStop> {
    const requirements = await this.documents.latestBody(run.key, ARTIFACTS.requirements.kind);
    if (!requirements?.trim()) {
      throw new SwarmloopError('requirements is missing');
    }
    const hosts = {
      ...this.config.env,
      ...(await this.registry.gitAccessFor(run.startedBy, run.codeHost)),
      clock: this.clock,
    };
    return rebaseFeatureRepos({
      root: root(this.config),
      key: run.key,
      repos: names,
      branch: await this.names.branchOf(run, names),
      prompt: run.prompt,
      denied: [],
      message: await this.names.squashMessageOf(run, names),
      author,
      hosts,
      originOf: (repo) => this.checkouts.originOf(repo),
      journal,
      tips: await this.tips.known(run, names),
      onBase: (repo, sha) => {
        bases.set(repo, sha);
      },
    });
  }

  /** Unfinished when this run is still on implement, or no implementation notes were stored. */
  private async checklistUnfinished(run: RunEntity): Promise<boolean> {
    if (run.currentStep === 'implement') {
      return true;
    }
    const notes = (await this.documents.latestBody(run.key, ARTIFACTS.implementation.kind)) ?? '';
    return notes.trim().length === 0;
  }

  private async startAtImplement(run: RunEntity): Promise<'start'> {
    const active = await this.flows.activePhases(run.id);
    const implementing = active.includes('implementation');
    const phases: PhaseName[] = implementing ? active : ['implementation', 'checks', 'code-review', 'ci'];
    if (!implementing) {
      await this.flows.noteFlow(run.key, phases, 'implement', 'rebase');
    }
    await this.runs.change(run.key, (fresh) => {
      writeRunState(fresh, { status: 'waiting', currentStep: 'implement' });
      fresh.stepStartedAt = null;
    });
    await this.markAgain(run, 'implement', phases);
    return 'start';
  }

  private async requireRun(key: string): Promise<RunEntity> {
    const run = await this.runs.findRun(key);
    if (!run) throw new NotFoundException(`${key} is missing`);
    return run;
  }
}
