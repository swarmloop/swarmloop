import type { RebaseHosts } from '../../git/rebase/types';
import { RebasedPublisher } from '../../steps/shared/publishing/rebased-publisher';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'fs';
import { join, relative } from 'path';
import { ConflictException, Injectable } from '@nestjs/common';
import { AppConfig } from '../../config/env/env';
import { ERROR_CODES, type ErrorCode } from '../../contract/reasons/error-codes';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { git, GIT_LIMITS, gitDetail, gitUnrecorded } from '../../git/git';
import { ignoredDirectories } from '../../git/ignored-entries';
import { parseJournal, REBASE_JOURNAL, storedBase, unfinished } from '../../git/rebase';
import { parseBranchNames } from '../../git/naming/stored-branch';
import { repoNames } from '../../git/repo-names';
import { readOnce } from '../../core/runtime/concurrency/read-once';
import { CheckoutRepository } from '../../history/accounts/checkout.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import { EventRepository } from '../../history/documents/event.repository';
import type { RunEntity } from '../../history/entities';
import { root } from '../../history/files/run-paths';
import { RunRepository } from '../../history/runs/run.repository';
import { assertRepoAllowed, resolveCheckoutPath } from '../../config/agents/checkout-path';
import { originProject, parsePipelineRefs } from '../../steps/pipeline/report/report';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import { BranchCheckout } from '../../steps/shared/git-work/branch-checkout';
import { CheckoutService, leftoverOnly, SCRATCH_RECORD } from '../../steps/shared/git-work/checkout.service';
import { RepositoryAccess } from '../../steps/shared/git-work/repository-access';
import { baseOf, type Base, type Checkout } from './worktree-base';

/**
 * The kind of the documents that hold the environment record of a repo, with its setup result. It repeats
 * `ENVIRONMENT` of `environment/project/environments.ts`, which the module boundaries do not let `pipeline/` import.
 */
const ENVIRONMENT = 'environment';

/** The codes that block a run until a person has fixed the cause. The reconciler and the driver never retry them. */
const BLOCKING: readonly ErrorCode[] = [
  ERROR_CODES.DISK_LOW,
  ERROR_CODES.WORKSPACE_LOST,
  ERROR_CODES.BRANCH_IN_USE,
  ERROR_CODES.BRANCH_DIVERGED,
  ERROR_CODES.REBASE_CONFLICT,
];

/** The error when it is one of the blocking codes of a workspace or disk check, else null. */
export function workspaceBlock(error: unknown): SwarmloopError | null {
  return error instanceof SwarmloopError && BLOCKING.includes(error.code) ? error : null;
}

/** What one ensure of a run reads, each at most once and only when a repository needs it. */
interface RunFacts {
  /** The read-only repositories of the run. */
  readOnly: () => Promise<string[]>;
  /** Whether the run's branch step is done. */
  made: () => Promise<boolean>;
  /** The run's pipeline ref document: the commits of its branch. Null when it has none. */
  pipelineRef: () => Promise<string | null>;
  /**
   * The run's branch names document: one line per written repository the branch step gave a branch. Read once, and read
   * again only after the pass stored a name, which changes it.
   */
  branchNames: () => Promise<string | null>;
  /** Drops the names document read so far, after a store of this pass changed it. */
  forgetBranchNames: () => void;
}

/**
 * Brings the worktrees of a run back before anything mounts them: a worktree that retention removed is added again
 * on the run's branch, one whose registration the host pruned is added fresh with its files copied back. A read-only
 * repository comes back detached on main; a written one left detached is put back on the run's branch, and a written one
 * that never had a branch is put on main and then on its new branch. A run whose worktrees are in place and on a branch
 * costs no git call.
 */
@Injectable()
export class WorkspaceGuard {
  constructor(
    private readonly checkouts: CheckoutService,
    private readonly branches: BranchCheckout,
    private readonly runs: RunRepository,
    private readonly documents: DocumentRepository,
    private readonly events: EventRepository,
    private readonly config: AppConfig,
    private readonly publisher: RebasedPublisher,
    private readonly origins: CheckoutRepository,
    private readonly access: RepositoryAccess,
  ) {}

  async ensure(run: RunEntity): Promise<void> {
    const base = root(this.config);
    const removed = run.workspace === 'removed';
    if (run.targetPath || (!removed && !existsSync(join(base, 'worktrees', run.key)))) {
      return;
    }
    const body = await this.documents.latestBody(run.key, ARTIFACTS.repos.kind);
    if (!body?.trim()) {
      return;
    }
    const hosts = await this.publisher.hostsFor(run);
    let names: Promise<string | null> | null = null;
    const facts: RunFacts = {
      readOnly: readOnce(() => this.access.readOnly(run)),
      made: readOnce(() => this.branches.made(run.id)),
      pipelineRef: readOnce(() => this.documents.latestBody(run.key, ARTIFACTS.pipelineRef.kind)),
      branchNames: () => (names ??= this.documents.latestBody(run.key, ARTIFACTS.branchNames.kind)),
      forgetBranchNames: () => {
        names = null;
      },
    };
    for (const name of validNames(body)) {
      await this.ensureRepo(run, name, removed, hosts, facts);
    }
    if (removed) {
      await this.runs.clearWorkspaceRemoved(run.key);
    }
  }

  /** The same check for a request of a person: a run that cannot go on is refused with a conflict that says why. */
  async ensureForRequest(run: RunEntity): Promise<void> {
    try {
      await this.ensure(run);
    } catch (error) {
      const block = workspaceBlock(error);
      throw block ? new ConflictException(block.message) : error;
    }
  }

  private async ensureRepo(
    run: RunEntity,
    name: string,
    removed: boolean,
    hosts: RebaseHosts,
    facts: RunFacts,
  ): Promise<void> {
    const worktree = join(root(this.config), 'worktrees', run.key, name);
    const present = existsSync(worktree);
    if (present && registrationPresent(worktree)) {
      return this.reattach(run, name, worktree, facts);
    }
    let checkout: Checkout;
    try {
      assertRepoAllowed(this.config.env.SWARMLOOP_REPOS, name);
      checkout = { name, path: resolveCheckoutPath(root(this.config), this.config.env.CHECKOUTS_ROOT, name, '') };
      this.checkouts.assertCheckout(checkout);
    } catch (error) {
      // A repo that was never prepared has no checkout to add a worktree from: its step reports that.
      if (removed || present) {
        throw error;
      }
      return;
    }
    if (present && (await this.checkouts.registered(checkout, worktree))) {
      return;
    }
    await this.checkouts.assertGit(checkout);
    if ((await facts.readOnly()).includes(name)) {
      return this.restoreOnMain(run, checkout, worktree, present, hosts);
    }
    await this.assertNoOpenRebase(run, name);
    const branch = await this.branches.branchFor(run, name, await facts.branchNames());
    const refs = parsePipelineRefs((await facts.pipelineRef()) ?? '');
    const project = await originProject(this.origins, name);
    const sha = refs.find((ref) => ref.project === project)?.sha || null;
    const keeps = present && !leftoverOnly(worktree);
    if (await this.neverBranched(name, keeps, sha, facts)) {
      await this.restoreOnMain(run, checkout, worktree, present, hosts);
      await this.putOnBranch(run, name, false, facts);
      return;
    }
    const base = await baseOf(this.origins, join(root(this.config), 'worktrees'), checkout, branch, sha, hosts);
    if (!base) {
      if (removed) {
        throw new SwarmloopError(
          `${name} workspace is lost: no branch ${branch}, no origin/${branch} and no commit left`,
          {
            code: ERROR_CODES.WORKSPACE_LOST,
          },
        );
      }
      return;
    }
    if (keeps) {
      await this.restoreFiles(run, checkout, worktree, base, branch);
    } else {
      rmSync(worktree, { recursive: true, force: true });
      await this.add(run, checkout, worktree, base, branch);
    }
    if (base.adopted > 0) {
      await this.events.recordLoop(run, 'adopted', base.adopted, `adopted ${base.adopted} commits`);
      await this.runs.bumpGeneration(run.key);
    }
    await this.markSetupStale(run, name);
  }

  /**
   * A repository that stands on main stands detached on origin's main or master, from a fetch that may fail (the error
   * propagates). Its files are kept when only the registration was pruned. Its base tip is recorded, as prepare records
   * it, and it is recorded as read only: a written one is then put on its branch by the branch checkout, which discards
   * this copy's throwaway changes first.
   */
  private async restoreOnMain(
    run: RunEntity,
    checkout: Checkout,
    worktree: string,
    present: boolean,
    hosts: RebaseHosts,
  ): Promise<void> {
    const ref = await storedBase(
      checkout.path,
      checkout.name,
      await this.origins.originOf(checkout.name),
      null,
      hosts,
      'prepare',
    );
    const base: Base = { ref, create: false, adopted: 0 };
    if (present && !leftoverOnly(worktree)) {
      await this.restoreFiles(run, checkout, worktree, base);
    } else {
      rmSync(worktree, { recursive: true, force: true });
      await this.add(run, checkout, worktree, base);
    }
    await this.checkouts.recordTip(run.key, checkout.name, worktree);
    await this.checkouts.recordScratch(worktree, true);
    await this.markSetupStale(run, checkout.name);
  }

  /**
   * A written repository that the branch step never gave a branch, with no files left and no published commit: the run
   * never made a branch for it. Only the branch step being done and the name missing from `branch_names` say so.
   */
  private async neverBranched(name: string, keeps: boolean, sha: string | null, facts: RunFacts): Promise<boolean> {
    if (keeps || sha !== null || !(await facts.made())) {
      return false;
    }
    return !parseBranchNames(await facts.branchNames()).has(name);
  }

  /**
   * A written copy that a read-only stay left detached goes back to the run's branch, once the branch step made it. The
   * branch checkout discards its throwaway changes, but only for a copy swarmloop recorded as read only, so a copy a
   * person detached is never touched; its ignored files stay. A copy in an unfinished rebase, or one of a read-only
   * repository, is left. The record stays until the switch worked, so a failed switch is retried by the next pass.
   */
  private async reattach(run: RunEntity, name: string, worktree: string, facts: RunFacts): Promise<void> {
    const gitDir = detachedGitDir(worktree);
    if (gitDir === null || rebaseInProgress(gitDir) || !existsSync(join(gitDir, SCRATCH_RECORD))) {
      return;
    }
    if ((await facts.readOnly()).includes(name) || !(await facts.made())) {
      return;
    }
    await this.putOnBranch(run, name, (await facts.pipelineRef()) !== null, facts);
  }

  /**
   * Puts a repository on its branch with the names document of this pass. A name the store adds changes the document, so
   * the next repository of the pass reads it again.
   */
  private async putOnBranch(run: RunEntity, name: string, committed: boolean, facts: RunFacts): Promise<void> {
    const names = await facts.branchNames();
    await this.branches.ensure(run, name, committed, names);
    if (!parseBranchNames(names).has(name)) {
      facts.forgetBranchNames();
    }
  }

  /** A worktree that is recreated does not carry a rebase on: the run is blocked as for a changed fingerprint. */
  private async assertNoOpenRebase(run: RunEntity, name: string): Promise<void> {
    const journal = parseJournal(await this.documents.latestBody(run.key, REBASE_JOURNAL));
    const entry = journal[name];
    if (unfinished(journal) && entry && entry.checkpoint !== 'completed' && entry.generation === run.generation) {
      throw new SwarmloopError(`${name} rebase blocked: the worktree was recreated before the rebase completed`, {
        code: ERROR_CODES.REBASE_CONFLICT,
      });
    }
  }

  /** Adds the worktree at the base: on `branch` when one is named, else detached at the base. */
  private async add(run: RunEntity, checkout: Checkout, worktree: string, base: Base, branch?: string): Promise<void> {
    mkdirSync(join(root(this.config), 'worktrees', run.key), { recursive: true });
    if (!existsSync(worktree) && (await this.listsPath(checkout, worktree))) {
      await this.checkouts.forgetWorktree(checkout, worktree);
    }
    const onBranch = branch === undefined ? undefined : { name: branch, create: base.create };
    await this.checkouts.addWorktree(run.key, checkout, worktree, base.ref, onBranch);
  }

  private async listsPath(checkout: Checkout, worktree: string): Promise<boolean> {
    const listed = await git(['-C', checkout.path, 'worktree', 'list', '--porcelain'], undefined, {
      timeoutMs: GIT_LIMITS.worktree,
    });
    return listed.split('\n').includes(`worktree ${worktree}`);
  }

  /** The registration is gone but the files are there: they move aside, a fresh worktree is added and they go back. */
  private async restoreFiles(
    run: RunEntity,
    checkout: Checkout,
    worktree: string,
    base: Base,
    branch?: string,
  ): Promise<void> {
    const aside = join(root(this.config), 'worktrees', run.key, `.${checkout.name}.moved`);
    rmSync(aside, { recursive: true, force: true });
    renameSync(worktree, aside);
    await this.add(run, checkout, worktree, base, branch);
    // The `.git` file in `aside` points to a registration that is gone, so git reads the fresh worktree's git dir.
    const gitDir = (await gitUnrecorded(['-C', worktree, 'rev-parse', '--absolute-git-dir'])).trim();
    const ignored = await ignoredDirectories(aside, gitDir);
    for (const entry of readdirSync(aside)) {
      if (entry !== '.git') {
        cpSync(join(aside, entry), join(worktree, entry), {
          recursive: true,
          force: true,
          filter: (src) => !ignored.has(relative(aside, src)),
        });
      }
    }
    try {
      await git(['-C', worktree, 'status', '--porcelain'], undefined, { timeoutMs: GIT_LIMITS.status });
    } catch (error) {
      throw new SwarmloopError(`${checkout.name} worktree failed: ${gitDetail(error)}`);
    }
    rmSync(aside, { recursive: true, force: true });
  }

  /** Drops the recorded setup run of a repo, so the next step runs the setup in the new worktree. */
  private async markSetupStale(run: RunEntity, repo: string): Promise<void> {
    for (const kind of [`${ENVIRONMENT}:${repo}`, ENVIRONMENT]) {
      const body = await this.documents.latestBody(run.key, kind);
      if (!body || body === 'null') {
        continue;
      }
      const record = JSON.parse(body) as { repo?: string; setup?: unknown };
      if (record.repo === repo && record.setup) {
        delete record.setup;
        await this.documents.putDocument(run, kind, JSON.stringify(record));
      }
    }
  }
}

/** The repo names of a `repos` document. A body that names none is left to the step, which reports it. */
function validNames(body: string): string[] {
  try {
    return repoNames(body);
  } catch {
    return [];
  }
}

/** What a worktree's `.git` is: a directory, a `gitdir:` pointer, missing, or something else that is no usable git dir. */
type DotGit = { kind: 'dir' | 'pointer'; gitDir: string } | { kind: 'missing' | 'unusable' };

/** Reads the `.git` of a worktree from its files, with no git call. */
function readDotGit(worktree: string): DotGit {
  const dotGit = join(worktree, '.git');
  try {
    if (statSync(dotGit).isDirectory()) {
      return { kind: 'dir', gitDir: dotGit };
    }
    const text = readFileSync(dotGit, 'utf8');
    return text.startsWith('gitdir: ')
      ? { kind: 'pointer', gitDir: text.slice('gitdir: '.length).trim() }
      : { kind: 'unusable' };
  } catch (error) {
    return { kind: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unusable' };
  }
}

/** The git dir of a worktree whose HEAD is detached, read from its files with no git call; null when it is on a branch. */
function detachedGitDir(worktree: string): string | null {
  const dotGit = readDotGit(worktree);
  if (dotGit.kind !== 'dir' && dotGit.kind !== 'pointer') {
    return null;
  }
  try {
    return readFileSync(join(dotGit.gitDir, 'HEAD'), 'utf8').startsWith('ref: ') ? null : dotGit.gitDir;
  } catch {
    return null;
  }
}

/** Whether a rebase is in progress in the git dir: git keeps its state in one of these folders. */
function rebaseInProgress(gitDir: string): boolean {
  return existsSync(join(gitDir, 'rebase-merge')) || existsSync(join(gitDir, 'rebase-apply'));
}

/**
 * Whether a worktree is intact: its `.git` is a repo of its own, or points at a registration that exists, or is missing
 * (a directory without a `.git` is kept as it is, since it was never a worktree of swarmloop). No git call.
 */
function registrationPresent(worktree: string): boolean {
  const dotGit = readDotGit(worktree);
  switch (dotGit.kind) {
    case 'dir':
    case 'missing':
      return true;
    case 'pointer':
      return existsSync(dotGit.gitDir);
    case 'unusable':
      return false;
  }
}
