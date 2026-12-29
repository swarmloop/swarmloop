import 'reflect-metadata';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import type { SwarmloopError } from '../../core/errors/swarmloop-error';
import { parseBranchNames } from '../../git/naming/stored-branch';
import { REBASE_JOURNAL } from '../../git/rebase';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { NOW } from '../../history/backlog/backlog.repository.spec-helpers';
import { DocumentRepository } from '../../history/documents/document.repository';
import { EventRepository } from '../../history/documents/event.repository';
import { RunEntity } from '../../history/entities';
import { storedState } from '../../history/run-state';
import { RunRepository } from '../../history/runs/run.repository';
import { VisitRepository } from '../../history/visits/visit.repository';
import { HELD_ACTION } from '../../steps/contract/route';
import { commitFile, git } from '../../steps/prepare/prepare.step.spec-helpers';
import { CheckoutService } from '../../steps/shared/git-work/checkout.service';
import { RunGuards } from './run-guards';
import { WorkspaceGuard } from './workspace-guard';
import { clean, freshRun, makeWorld, type World } from './workspace.spec-helpers';

const SETUP = JSON.stringify({ repo: 'demo', ref: 'abc', config: {}, setup: { command: 'npm ci', exitCode: 0 } });

async function ensure(world: World): Promise<void> {
  await world.app.get(WorkspaceGuard).ensure(await freshRun(world));
}

/** Links the run to a backlog that marks `readOnly` repositories, as the run of a backlog task is linked. */
async function linkBacklog(world: World, readOnly: string[]): Promise<void> {
  const backlog = await world.app.get(BacklogRepository).saveBacklog({
    name: 'swarmloop',
    owner: 'ada',
    repositories: ['demo'],
    readOnly,
    mergeMode: 'ok',
    paused: false,
    createdAt: NOW,
  });
  await world.app.get(DataSource).manager.update(RunEntity, { key: world.key }, { backlogId: backlog.id });
}

/** Records that the run's branch step is done, as the step does when it finishes. */
async function branchStepDone(world: World): Promise<void> {
  const now = new Date().toISOString();
  await world.app.get(VisitRepository).finishVisit(await freshRun(world), {
    step: 'branch',
    model: null,
    mode: null,
    startedAt: now,
    finishedAt: now,
    durationMs: 0,
    status: 'done',
    exitCode: 0,
    killReason: null,
    tokensIn: 0,
    tokensOut: 0,
    usd: 0,
    samples: [],
    document: null,
    resumed: false,
  });
}

/** A copy a read-only stay left detached: its HEAD is off the branch, and it holds an ignored file and changes. */
function leftDetached(world: World): void {
  commitFile(world.worktree, '.gitignore', '.env\n', 'ignore');
  git(world.worktree, ['checkout', '--detach']);
  writeFileSync(join(world.worktree, '.env'), 'TOKEN=1\n');
  writeFileSync(join(world.worktree, 'scratch.txt'), 'new\n');
  writeFileSync(join(world.worktree, 'feature.txt'), 'edited\n');
}

/** The run's branch is gone everywhere, and no commit was published: the branch step made it, and nothing is left of it. */
async function branchGone(world: World): Promise<void> {
  await clean(world);
  git(world.clone, ['branch', '-D', world.branch]);
  git(world.remote, ['branch', '-D', world.branch]);
  await world.app.get(DocumentRepository).putDocument(await freshRun(world), 'pipeline_ref', '');
  await branchStepDone(world);
}

/** What a host's prune leaves: the registration is gone and the files are where they were. */
function prunedRegistration(world: World): void {
  git(world.clone, ['worktree', 'unlock', world.worktree]);
  git(world.clone, ['worktree', 'prune', '--expire', 'now']);
  renameSync(world.worktree, `${world.worktree}-hold`);
  git(world.clone, ['worktree', 'prune', '--expire', 'now']);
  renameSync(`${world.worktree}-hold`, world.worktree);
}

async function failure(world: World): Promise<SwarmloopError> {
  try {
    await ensure(world);
  } catch (error) {
    return error as SwarmloopError;
  }
  throw new Error('ensure did not throw');
}

/** Makes the branch of the world diverge: a local commit here, and a pushed commit from another clone. Returns the remote tip. */
function diverge(world: World): string {
  git(world.clone, ['checkout', world.branch]);
  commitFile(world.clone, 'local.txt', 'local\n', 'local');
  git(world.clone, ['checkout', 'main']);
  const other = join(world.parent, 'other');
  git(world.parent, ['clone', world.remote, other]);
  git(other, ['checkout', world.branch]);
  commitFile(other, 'remote.txt', 'remote\n', 'remote');
  git(other, ['push', 'origin', world.branch]);
  return git(other, ['rev-parse', 'HEAD']);
}

describe('WorkspaceGuard', () => {
  let world: World;

  afterEach(async () => {
    await world.app.close();
  });

  it('recreates a removed worktree on the local branch, locked, and marks the setup stale', async () => {
    world = await makeWorld('PROJ-1');
    const documents = world.app.get(DocumentRepository);
    await documents.putDocument(await freshRun(world), 'environment:demo', SETUP);
    await clean(world);
    expect(existsSync(world.worktree)).toBe(false);

    await ensure(world);

    expect(git(world.worktree, ['branch', '--show-current'])).toBe(world.branch);
    expect(existsSync(join(world.worktree, 'feature.txt'))).toBe(true);
    expect(git(world.clone, ['worktree', 'list', '--porcelain'])).toContain('locked swarmloop run PROJ-1');
    expect((await freshRun(world)).workspace).toBeNull();
    const record = JSON.parse((await documents.latestBody('PROJ-1', 'environment:demo')) ?? '{}');
    expect(record.setup).toBeUndefined();
  });

  it('does nothing for a run whose worktree is in place', async () => {
    world = await makeWorld('PROJ-2');
    const before = git(world.worktree, ['rev-parse', 'HEAD']);

    await ensure(world);

    expect(git(world.worktree, ['rev-parse', 'HEAD'])).toBe(before);
    expect(git(world.clone, ['worktree', 'list', '--porcelain'])).toContain('locked');
  });

  it('recreates from origin/<branch> when the local branch is gone', async () => {
    world = await makeWorld('PROJ-3');
    await clean(world);
    git(world.clone, ['branch', '-D', world.branch]);

    await ensure(world);

    expect(git(world.worktree, ['branch', '--show-current'])).toBe(world.branch);
    expect(git(world.worktree, ['rev-parse', 'HEAD'])).toBe(world.sha);
  });

  it('recreates from the published SHA when the local branch and origin are both gone', async () => {
    world = await makeWorld('PROJ-4', 'github');
    await clean(world);
    git(world.clone, ['branch', '-D', world.branch]);

    await ensure(world);

    expect(git(world.worktree, ['branch', '--show-current'])).toBe(world.branch);
    expect(git(world.worktree, ['rev-parse', 'HEAD'])).toBe(world.sha);
  });

  it('matches the published SHA through the stored origin when the folder git origin names another project', async () => {
    world = await makeWorld('PROJ-4B', 'github');
    await clean(world);
    git(world.clone, ['branch', '-D', world.branch]);
    git(world.clone, ['remote', 'set-url', 'origin', 'git@github.com:acme/moved.git']);

    await ensure(world);

    expect(git(world.worktree, ['rev-parse', 'HEAD'])).toBe(world.sha);
  });

  it('blocks with WORKSPACE_LOST, naming the repo, when nothing is left', async () => {
    world = await makeWorld('PROJ-5', 'github');
    await clean(world);
    git(world.clone, ['branch', '-D', world.branch]);
    await world.app
      .get(DocumentRepository)
      .putDocument(await freshRun(world), 'pipeline_ref', 'project: acme/demo\nref: x\nsha: deadbeef\n');

    const error = await failure(world);

    expect(error.code).toBe(ERROR_CODES.WORKSPACE_LOST);
    expect(error.message).toContain('demo');
    expect(existsSync(world.worktree)).toBe(false);
  });

  it('keeps an uncommitted change when the host pruned the registration', async () => {
    world = await makeWorld('PROJ-6');
    writeFileSync(join(world.worktree, 'feature.txt'), 'edited\n');
    writeFileSync(join(world.worktree, 'scratch.txt'), 'new\n');
    git(world.clone, ['worktree', 'unlock', world.worktree]);
    git(world.clone, ['worktree', 'prune', '--expire', 'now']);
    renameSync(world.worktree, `${world.worktree}-hold`);
    git(world.clone, ['worktree', 'prune', '--expire', 'now']);
    renameSync(`${world.worktree}-hold`, world.worktree);
    expect(git(world.clone, ['worktree', 'list', '--porcelain'])).not.toContain(world.worktree);

    await ensure(world);

    expect(readFileSync(join(world.worktree, 'feature.txt'), 'utf8')).toBe('edited\n');
    expect(readFileSync(join(world.worktree, 'scratch.txt'), 'utf8')).toBe('new\n');
    expect(git(world.worktree, ['status', '--porcelain'])).toContain('scratch.txt');
    expect(git(world.clone, ['worktree', 'list', '--porcelain'])).toContain(world.worktree);
    expect(existsSync(join(world.swarm, 'worktrees', 'PROJ-6', '.demo.moved'))).toBe(false);
  });

  it.each([
    ['a Python .venv', '.venv', '.venv'],
    ['a JavaScript node_modules', 'node_modules', 'node_modules'],
    ['a nested ignored directory', 'apps/.venv', '.venv'],
  ])('does not restore %s that git ignores, and restores .env', async (_label, folder, rule) => {
    world = await makeWorld('PROJ-9');
    writeFileSync(join(world.worktree, '.gitignore'), `${rule}/\n.env\n`);
    mkdirSync(join(world.worktree, folder), { recursive: true });
    writeFileSync(join(world.worktree, folder, 'lib.txt'), 'dependency\n');
    writeFileSync(join(world.worktree, '.env'), 'TOKEN=1\n');
    git(world.clone, ['worktree', 'unlock', world.worktree]);
    git(world.clone, ['worktree', 'prune', '--expire', 'now']);
    renameSync(world.worktree, `${world.worktree}-hold`);
    git(world.clone, ['worktree', 'prune', '--expire', 'now']);
    renameSync(`${world.worktree}-hold`, world.worktree);

    await ensure(world);

    expect(existsSync(join(world.worktree, folder))).toBe(false);
    expect(readFileSync(join(world.worktree, '.env'), 'utf8')).toBe('TOKEN=1\n');
    expect(readFileSync(join(world.worktree, '.gitignore'), 'utf8')).toContain(rule);
  });

  it('keeps a locked registration through a host-style prune with the worktree path missing', async () => {
    world = await makeWorld('PROJ-7');
    renameSync(world.worktree, `${world.worktree}-away`);

    git(world.clone, ['worktree', 'prune', '--expire', 'now']);

    expect(git(world.clone, ['worktree', 'list', '--porcelain'])).toContain(world.worktree);
  });

  it('blocks with BRANCH_IN_USE, naming the path, when a person has the branch checked out', async () => {
    world = await makeWorld('PROJ-8');
    await clean(world);
    git(world.clone, ['checkout', world.branch]);

    const error = await failure(world);

    expect(error.code).toBe(ERROR_CODES.BRANCH_IN_USE);
    expect(error.message).toContain(world.clone);
    expect(error.message).toContain(`swarmloop/${world.branch}`);
    expect(error.message).not.toContain('Resume');
    expect(existsSync(world.worktree)).toBe(false);
  });

  it('stores a held BRANCH_IN_USE block with the planner that holds it, and no Resume', async () => {
    world = await makeWorld('PROJ-12');
    await clean(world);
    git(world.clone, ['checkout', world.branch]);

    const message = await world.app.get(RunGuards).workspaceStop(world.key, 'implement');

    const { reason } = storedState(await freshRun(world));
    expect(reason).toMatchObject({ code: ERROR_CODES.BRANCH_IN_USE, on: 'planner' });
    expect(reason?.message).toBe(`${message} ${HELD_ACTION}`);
    expect(reason?.message).not.toContain('Resume');
  });

  it('adopts local commits the published SHA lacks, once, and continues from that tip', async () => {
    world = await makeWorld('PROJ-9', 'github');
    await clean(world);
    git(world.clone, ['checkout', world.branch]);
    commitFile(world.clone, 'mine.txt', 'mine\n', 'mine');
    git(world.clone, ['checkout', 'main']);
    const tip = git(world.clone, ['rev-parse', world.branch]);

    await ensure(world);
    await ensure(world);

    expect(git(world.worktree, ['rev-parse', 'HEAD'])).toBe(tip);
    expect((await freshRun(world)).generation).toBe(1);
    const loops = await world.app.get(EventRepository).listLoops((await freshRun(world)).id);
    expect(loops.map((loop) => loop.reason)).toEqual(['adopted 1 commits']);
  });

  it('blocks with BRANCH_DIVERGED and pushes nothing when local and remote both moved', async () => {
    world = await makeWorld('PROJ-10');
    await clean(world);
    const remoteTip = diverge(world);

    const error = await failure(world);

    expect(error.code).toBe(ERROR_CODES.BRANCH_DIVERGED);
    expect(error.message).not.toContain('Resume');
    expect(git(world.remote, ['rev-parse', world.branch])).toBe(remoteTip);
    expect(existsSync(world.worktree)).toBe(false);
  });

  it('stores a held BRANCH_DIVERGED block with the planner that holds it, and no Resume', async () => {
    world = await makeWorld('PROJ-13');
    await clean(world);
    diverge(world);

    const message = await world.app.get(RunGuards).workspaceStop(world.key, 'implement');

    const { reason } = storedState(await freshRun(world));
    expect(reason).toMatchObject({ code: ERROR_CODES.BRANCH_DIVERGED, on: 'planner' });
    expect(reason?.message).toBe(`${message} ${HELD_ACTION}`);
    expect(reason?.message).not.toContain('Resume');
  });

  it('blocks with REBASE_CONFLICT, naming the repo, instead of using a recreated worktree', async () => {
    world = await makeWorld('PROJ-11');
    const run = await freshRun(world);
    const entry = {
      path: world.worktree,
      branch: world.branch,
      oldHead: world.sha,
      fingerprint: 'f',
      protectRef: `refs/swarmloop/pre-rebase/${world.branch}`,
      expectedRemoteTip: null,
      baseSha: 'b',
      checkpoint: 'applying',
      generation: run.generation,
    };
    await world.app.get(DocumentRepository).putDocument(run, REBASE_JOURNAL, JSON.stringify({ demo: entry }));
    await clean(world);

    const error = await failure(world);

    expect(error.code).toBe(ERROR_CODES.REBASE_CONFLICT);
    expect(error.message).toContain('demo');
    expect(existsSync(world.worktree)).toBe(false);
  });

  it('leaves a run that never prepared alone', async () => {
    world = await makeWorld('PROJ-12');
    const runs = world.app.get(RunRepository);
    const fresh = await runs.begin('PROJ-13', 'requirements');

    await world.app.get(WorkspaceGuard).ensure(fresh);

    expect(existsSync(join(world.swarm, 'worktrees', 'PROJ-13'))).toBe(false);
  });

  it('adds a removed read-only worktree back detached at main, with no branch and no lost workspace', async () => {
    world = await makeWorld('PROJ-20');
    await linkBacklog(world, ['demo']);
    await clean(world);

    await ensure(world);

    expect(git(world.worktree, ['branch', '--show-current'])).toBe('');
    expect(git(world.worktree, ['rev-parse', 'HEAD'])).toBe(git(world.remote, ['rev-parse', 'main']));
  });

  it('brings back a pruned read-only worktree detached, with its files kept', async () => {
    world = await makeWorld('PROJ-21');
    await linkBacklog(world, ['demo']);
    writeFileSync(join(world.worktree, 'scratch.txt'), 'installed\n');
    prunedRegistration(world);

    await ensure(world);

    expect(readFileSync(join(world.worktree, 'scratch.txt'), 'utf8')).toBe('installed\n');
    expect(git(world.worktree, ['branch', '--show-current'])).toBe('');
    expect(git(world.clone, ['worktree', 'list', '--porcelain'])).toContain(world.worktree);
  });

  it('puts a written copy left detached back on the run branch, clean, with ignored files kept', async () => {
    world = await makeWorld('PROJ-22');
    leftDetached(world);
    await world.app.get(CheckoutService).recordScratch(world.worktree, true);
    await branchStepDone(world);

    await ensure(world);

    expect(git(world.worktree, ['branch', '--show-current'])).toBe(world.branch);
    expect(readFileSync(join(world.worktree, 'feature.txt'), 'utf8')).toBe('feature\n');
    expect(existsSync(join(world.worktree, 'scratch.txt'))).toBe(false);
    expect(readFileSync(join(world.worktree, '.env'), 'utf8')).toBe('TOKEN=1\n');
  });

  it('keeps the record of a written copy whose switch failed, and puts it on the branch on the next pass', async () => {
    world = await makeWorld('PROJ-27');
    leftDetached(world);
    await world.app.get(CheckoutService).recordScratch(world.worktree, true);
    await branchStepDone(world);
    git(world.clone, ['checkout', world.branch]);

    await expect(ensure(world)).rejects.toThrow('branch failed');
    expect(existsSync(join(world.worktree, 'scratch.txt'))).toBe(false);

    git(world.clone, ['checkout', 'main']);
    await ensure(world);

    expect(git(world.worktree, ['branch', '--show-current'])).toBe(world.branch);
  });

  it('leaves a detached written copy as it is before the branch step is done, and during a rebase', async () => {
    world = await makeWorld('PROJ-23');
    leftDetached(world);
    await world.app.get(CheckoutService).recordScratch(world.worktree, true);

    await ensure(world);

    expect(git(world.worktree, ['branch', '--show-current'])).toBe('');
    expect(existsSync(join(world.worktree, 'scratch.txt'))).toBe(true);

    await branchStepDone(world);
    mkdirSync(join(git(world.worktree, ['rev-parse', '--absolute-git-dir']), 'rebase-merge'), { recursive: true });
    await ensure(world);

    expect(git(world.worktree, ['branch', '--show-current'])).toBe('');
    expect(existsSync(join(world.worktree, 'scratch.txt'))).toBe(true);
  });

  it('leaves a detached read-only copy as it is, even after the branch step is done', async () => {
    world = await makeWorld('PROJ-24');
    await linkBacklog(world, ['demo']);
    leftDetached(world);
    await world.app.get(CheckoutService).recordScratch(world.worktree, true);
    await branchStepDone(world);

    await ensure(world);

    expect(git(world.worktree, ['branch', '--show-current'])).toBe('');
    expect(existsSync(join(world.worktree, 'scratch.txt'))).toBe(true);
  });

  it('leaves a copy alone once it is prepared as written, even if it stood as read only before', async () => {
    world = await makeWorld('PROJ-26');
    const checkouts = world.app.get(CheckoutService);
    await checkouts.recordScratch(world.worktree, true);
    await checkouts.recordScratch(world.worktree, false);
    leftDetached(world);
    await branchStepDone(world);

    await ensure(world);

    expect(git(world.worktree, ['branch', '--show-current'])).toBe('');
    expect(existsSync(join(world.worktree, 'scratch.txt'))).toBe(true);
  });

  it('puts a written repository the branch step never gave a branch on the run branch, from origin main', async () => {
    world = await makeWorld('PROJ-28');
    await branchGone(world);
    git(world.clone, ['checkout', 'main']);
    commitFile(world.clone, 'next.txt', 'next\n', 'next');
    git(world.clone, ['push', 'origin', 'main']);

    await ensure(world);

    const newMain = git(world.remote, ['rev-parse', 'main']);
    const stored = parseBranchNames(await world.app.get(DocumentRepository).latestBody('PROJ-28', 'branch_names'));
    expect(git(world.worktree, ['branch', '--show-current'])).toBe(stored.get('demo'));
    expect(git(world.worktree, ['rev-parse', 'HEAD'])).toBe(newMain);
    expect((await freshRun(world)).baseTips?.demo).toBe(newMain);
    expect((await freshRun(world)).workspace).toBeNull();
  });

  it('reports the workspace lost for a written repository whose branch the run made and that is gone', async () => {
    world = await makeWorld('PROJ-29');
    await branchGone(world);
    await world.app
      .get(DocumentRepository)
      .putDocument(await freshRun(world), 'branch_names', `demo ${world.branch}\n`);

    const error = await failure(world);

    expect(error.code).toBe(ERROR_CODES.WORKSPACE_LOST);
    expect(error.message).toContain('demo');
    expect(existsSync(world.worktree)).toBe(false);
  });

  it('leaves a detached copy that swarmloop never recorded as read only, even after the branch step is done', async () => {
    world = await makeWorld('PROJ-25');
    leftDetached(world);
    await branchStepDone(world);

    await ensure(world);

    expect(git(world.worktree, ['branch', '--show-current'])).toBe('');
    expect(readFileSync(join(world.worktree, 'scratch.txt'), 'utf8')).toBe('new\n');
  });
});
