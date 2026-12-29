import 'reflect-metadata';

import { getRepositoryToken } from '@nestjs/typeorm';

import { existsSync, mkdirSync, readFileSync, rmSync } from 'fs';

import { mkdtemp, writeFile } from 'fs/promises';

import { tmpdir } from 'os';

import { join } from 'path';

import { DataSource, type Repository } from 'typeorm';

import { CheckoutRepository } from '../../history/accounts/checkout.repository';
import { CheckoutEntity, DocumentEntity, RunEntity, StepStatEntity } from '../../history/entities';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { NOW } from '../../history/backlog/backlog.repository.spec-helpers';

import { RunRepository } from '../../history/runs/run.repository';

import { DocumentRepository } from '../../history/documents/document.repository';

import { PipelineService } from '../../pipeline/pipeline.service';
import { backgroundWork } from '../../core/runtime/background-work';

import { PrepareStep } from './prepare.step';

import { boot, seedRequirements, repoWithMain, git, hostFetch, commitFile } from './prepare.step.spec-helpers';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { RunHosts } from '../../integrations/code-host/run-hosts';

describe('prepare step', () => {
  it('fails when no project was stored and does not scan other repositories', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'swarmloop-prepare-empty-'));
    const swarm = join(parent, 'swarm');
    const workspace = join(parent, 'workspace');
    mkdirSync(swarm);
    mkdirSync(workspace);
    const decoy = join(parent, 'decoy');
    git(parent, ['init', '-b', 'main', decoy]);
    commitFile(decoy, 'README', 'decoy\n', 'decoy');
    const app = await boot(swarm, '../workspace');
    try {
      await seedRequirements(app, 'PROJ-8');
      const result = await app.get(PipelineService).step('prepare', 'PROJ-8');
      expect(result.exitCode).toBe(1);
      expect(result.message).toContain('projects is missing');
      expect(existsSync(join(workspace, 'PROJ-8'))).toBe(false);
      expect(existsSync(join(swarm, 'worktrees', 'decoy'))).toBe(false);
    } finally {
      await app.close();
    }
  });

  it('stores the selected projects on the run before the first step', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'swarmloop-prepare-pin-'));
    const swarm = join(parent, 'swarm');
    mkdirSync(swarm);
    const app = await boot(swarm, '..');
    try {
      const runs = app.get(RunRepository);
      const pipeline = app.get(PipelineService);
      const started = await pipeline.startDetached('PROJ-3', { prompt: 'ship the field', projects: ['app'] });
      expect(started).toEqual({ kind: 'started' });
      const pinned = await runs.findRun('PROJ-3');
      expect(pinned?.projects).toBe('app\n');
      await backgroundWork.settled();
    } finally {
      await app.close();
    }
  });

  it('prepares only the stored project', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'swarmloop-prepare-project-'));
    const swarm = join(parent, 'swarm');
    mkdirSync(swarm);
    repoWithMain(parent, 'app');
    repoWithMain(parent, 'other');
    const app = await boot(swarm, '..');
    try {
      await seedRequirements(app, 'PROJ-9');
      const runs = app.get(RunRepository);
      const run = await runs.findRun('PROJ-9');
      if (!run) {
        throw new Error('run is missing');
      }
      run.projects = 'app\n';
      await storeRun(runs, run);
      const result = await app.get(PipelineService).step('prepare', 'PROJ-9');
      expect(result.exitCode).toBe(0);
      expect((await runs.findRun('PROJ-9'))?.codeHost).toBe('');
      expect(existsSync(join(swarm, 'worktrees', 'PROJ-9', 'app'))).toBe(true);
      expect(existsSync(join(swarm, 'worktrees', 'PROJ-9', 'other'))).toBe(false);
      expect(existsSync(join(parent, 'PROJ-9'))).toBe(false);
    } finally {
      await app.close();
    }
  });

  it('stands a read-only repository detached on main and a written one on the prompt branch', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'swarmloop-prepare-read-only-'));
    const swarm = join(parent, 'swarm');
    mkdirSync(swarm);
    const web = repoWithMain(parent, 'web');
    const api = repoWithMain(parent, 'api');
    for (const clone of [web, api]) {
      git(clone, ['checkout', '-b', 'feature/PROJ-30']);
      commitFile(clone, 'feature.txt', 'feature\n', 'feature');
      git(clone, ['push', 'origin', 'feature/PROJ-30']);
      git(clone, ['checkout', 'main']);
    }
    const app = await boot(swarm, '..');
    try {
      await seedRequirements(app, 'PROJ-30');
      const runs = app.get(RunRepository);
      const run = await runs.findRun('PROJ-30');
      if (!run) {
        throw new Error('run is missing');
      }
      run.projects = 'web\napi\n';
      run.prompt = 'branch: feature/PROJ-30\n';
      await storeRun(runs, run);
      const checkouts = app.get<Repository<CheckoutEntity>>(getRepositoryToken(CheckoutEntity));
      for (const [name, clone] of [
        ['web', web],
        ['api', api],
      ]) {
        await checkouts.save(
          checkouts.create({ name, path: clone, origin: git(clone, ['remote', 'get-url', 'origin']) }),
        );
      }
      const backlog = await app.get(BacklogRepository).saveBacklog({
        name: 'swarmloop',
        owner: 'ada',
        repositories: ['web', 'api'],
        readOnly: ['api'],
        mergeMode: 'ok',
        paused: false,
        createdAt: NOW,
      });
      await app.get(DataSource).manager.update(RunEntity, { key: 'PROJ-30' }, { backlogId: backlog.id });

      const result = await app.get(PipelineService).step('prepare', 'PROJ-30');

      expect(result.exitCode).toBe(0);
      const worktrees = join(swarm, 'worktrees', 'PROJ-30');
      expect(git(join(worktrees, 'web'), ['rev-parse', 'HEAD'])).toBe(git(web, ['rev-parse', 'feature/PROJ-30']));
      expect(git(join(worktrees, 'api'), ['rev-parse', 'HEAD'])).toBe(git(api, ['rev-parse', 'origin/main']));
      expect(git(join(worktrees, 'api'), ['branch', '--show-current'])).toBe('');
    } finally {
      await app.close();
    }
  });

  it('refuses a repository outside SWARMLOOP_REPOS and prepares a listed one', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'swarmloop-prepare-repos-'));
    const swarm = join(parent, 'swarm');
    mkdirSync(swarm);
    repoWithMain(parent, 'app');
    repoWithMain(parent, 'other');
    const app = await boot(swarm, '..', {}, 'app');
    try {
      await seedRequirements(app, 'PROJ-10');
      const runs = app.get(RunRepository);
      const run = await runs.findRun('PROJ-10');
      if (!run) {
        throw new Error('run is missing');
      }
      run.projects = 'other\n';
      await storeRun(runs, run);
      const refused = await app.get(PipelineService).step('prepare', 'PROJ-10');
      expect(refused.exitCode).toBe(1);
      expect(refused.message).toContain('other is not in SWARMLOOP_REPOS');
      expect(existsSync(join(swarm, 'worktrees', 'PROJ-10', 'other'))).toBe(false);
      await seedRequirements(app, 'PROJ-11');
      const listed = await runs.findRun('PROJ-11');
      if (!listed) {
        throw new Error('run is missing');
      }
      listed.projects = 'app\n';
      await storeRun(runs, listed);
      const ok = await app.get(PipelineService).step('prepare', 'PROJ-11');
      expect(ok.exitCode).toBe(0);
      expect(existsSync(join(swarm, 'worktrees', 'PROJ-11', 'app'))).toBe(true);
      expect(app.get(PrepareStep).listProjects().projects).toEqual(['app']);
      await expect(app.get(PrepareStep).addClone('other')).rejects.toThrow('other is not in SWARMLOOP_REPOS');
    } finally {
      await app.close();
    }
  });

  it('registers a clone by folder name and refuses a missing one', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'swarmloop-prepare-add-'));
    const swarm = join(parent, 'swarm');
    mkdirSync(swarm);
    repoWithMain(parent, 'demo');
    const app = await boot(swarm, '..');
    try {
      const prepare = app.get(PrepareStep);
      await expect(prepare.addClone('missing')).rejects.toThrow('missing is not a git checkout');
      expect(await prepare.addClone('demo')).toEqual({ name: 'demo' });
      expect(await prepare.listClones()).toEqual([{ name: 'demo' }]);
      expect(await app.get(CheckoutRepository).originOf('demo')).toBe(
        git(join(parent, 'demo'), ['remote', 'get-url', 'origin']),
      );
    } finally {
      await app.close();
    }
  });

  it('stores an empty origin for a folder with no remote', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'swarmloop-prepare-add-none-'));
    const swarm = join(parent, 'swarm');
    mkdirSync(swarm);
    git(repoWithMain(parent, 'demo'), ['remote', 'remove', 'origin']);
    const app = await boot(swarm, '..');
    try {
      await app.get(PrepareStep).addClone('demo');
      expect(await app.get(CheckoutRepository).originOf('demo')).toBe('');
    } finally {
      await app.close();
    }
  });

  it('resolves an empty checkout path from CHECKOUTS_ROOT and ignores other directories', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'swarmloop-prepare-root-'));
    const swarm = join(parent, 'swarm');
    mkdirSync(swarm);
    const clone = repoWithMain(parent, 'demo');
    repoWithMain(parent, 'other');
    const app = await boot(swarm, '..');
    try {
      await seedRequirements(app, 'PROJ-15');
      const checkouts = app.get<Repository<CheckoutEntity>>(getRepositoryToken(CheckoutEntity));
      await checkouts.save(
        checkouts.create({ name: 'demo', path: '', origin: git(clone, ['remote', 'get-url', 'origin']) }),
      );
      const result = await app.get(PipelineService).step('prepare', 'PROJ-15');
      expect(result.exitCode).toBe(0);
      const worktree = join(swarm, 'worktrees', 'PROJ-15', 'demo');
      expect(git(worktree, ['rev-parse', 'HEAD'])).toBe(git(clone, ['rev-parse', 'origin/main']));
      expect(existsSync(join(swarm, 'worktrees', 'PROJ-15', 'other'))).toBe(false);
      expect((await app.get(RunRepository).findRun('PROJ-15'))?.baseTips).toEqual({
        demo: git(clone, ['rev-parse', 'origin/main']),
      });
      expect((await checkouts.findOneBy({ name: 'demo' }))?.path).toBe('');
    } finally {
      await app.close();
    }
  });

  it('keeps an absolute checkout path when CHECKOUTS_ROOT is set', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'swarmloop-prepare-abs-'));
    const swarm = join(parent, 'swarm');
    mkdirSync(swarm);
    repoWithMain(parent, 'demo');
    const clone = repoWithMain(parent, 'real');
    const app = await boot(swarm, '..');
    try {
      await seedRequirements(app, 'PROJ-16');
      const checkouts = app.get<Repository<CheckoutEntity>>(getRepositoryToken(CheckoutEntity));
      await checkouts.save(
        checkouts.create({ name: 'demo', path: clone, origin: git(clone, ['remote', 'get-url', 'origin']) }),
      );
      const result = await app.get(PipelineService).step('prepare', 'PROJ-16');
      expect(result.exitCode).toBe(0);
      const worktree = join(swarm, 'worktrees', 'PROJ-16', 'demo');
      expect(existsSync(join(worktree, 'README'))).toBe(true);
      expect(git(worktree, ['rev-parse', 'HEAD'])).toBe(git(clone, ['rev-parse', 'origin/main']));
    } finally {
      await app.close();
    }
  });

  it('fetches origin and adds a detached worktree without touching the dirty checkout', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-prepare-git-'));
    const clone = join(root, 'clone');
    const remote = join(root, 'remote.git');
    const publisher = join(root, 'publisher');
    const decoy = join(root, 'decoy');
    git(root, ['init', '-b', 'main', clone]);
    commitFile(clone, 'README', 'base\n', 'base');
    git(root, ['init', '--bare', remote]);
    git(remote, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
    git(clone, ['remote', 'add', 'origin', remote]);
    git(clone, ['push', '-u', 'origin', 'main']);
    git(clone, ['checkout', '-b', 'dirty']);
    await writeFile(join(clone, 'local.txt'), 'noise\n');
    git(root, ['clone', remote, publisher]);
    commitFile(publisher, 'NEXT', 'next\n', 'next');
    git(publisher, ['push', 'origin', 'main']);
    git(root, ['init', '-b', 'main', decoy]);
    commitFile(decoy, 'README', 'decoy\n', 'decoy');

    const app = await boot(root);
    try {
      await seedRequirements(app, 'PROJ-9');
      const checkouts = app.get<Repository<CheckoutEntity>>(getRepositoryToken(CheckoutEntity));
      await checkouts.save(
        checkouts.create({ name: 'demo', path: clone, origin: git(clone, ['remote', 'get-url', 'origin']) }),
      );
      const pipeline = app.get(PipelineService);
      const result = await pipeline.step('prepare', 'PROJ-9');
      expect(result.exitCode).toBe(0);
      expect(result.message).toContain('prepare done');
      expect(result.message).toContain('shared Docker stack');

      const worktree = join(root, 'worktrees', 'PROJ-9', 'demo');
      expect(git(worktree, ['rev-parse', 'HEAD'])).toBe(git(clone, ['rev-parse', 'origin/main']));
      expect(git(worktree, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('HEAD');
      expect(existsSync(join(worktree, 'NEXT'))).toBe(true);
      expect(existsSync(join(clone, 'NEXT'))).toBe(false);
      expect(existsSync(join(clone, 'local.txt'))).toBe(true);
      expect(git(clone, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('dirty');
      expect(existsSync(join(root, 'worktrees', 'PROJ-9', 'decoy'))).toBe(false);
      expect(await app.get(DocumentRepository).latestBody('PROJ-9', 'repos')).toBeNull();

      const run = await app.get(RunRepository).findRun('PROJ-9');
      expect(run?.status).toBe('waiting');
      expect(run?.currentStep).toBe('research');
      const stats = await app.get<Repository<StepStatEntity>>(getRepositoryToken(StepStatEntity)).find();
      expect(stats.some((stat) => stat.step === 'prepare' && stat.status === 'done')).toBe(true);

      await writeFile(join(worktree, 'note.txt'), 'keep\n');
      const again = await pipeline.step('prepare', 'PROJ-9');
      expect(again.exitCode).toBe(0);
      expect(existsSync(join(worktree, 'note.txt'))).toBe(true);
      expect(git(clone, ['worktree', 'list'])).toContain(worktree);
      expect(
        git(clone, ['worktree', 'list'])
          .split('\n')
          .filter((line) => line.includes('worktrees')),
      ).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it('fetches the remote tip through the token url when origin is ssh', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-prepare-ssh-'));
    const clone = repoWithMain(root, 'clone');
    const bare = join(root, 'clone.git');
    const stale = git(clone, ['rev-parse', 'origin/main']);
    const publisher = join(root, 'publisher');
    git(root, ['clone', bare, publisher]);
    commitFile(publisher, 'NEXT', 'next\n', 'next');
    git(publisher, ['push', 'origin', 'main']);
    const tip = git(bare, ['rev-parse', 'refs/heads/main']);
    expect(tip).not.toBe(stale);
    git(clone, ['remote', 'set-url', 'origin', 'git@gitlab.example:group/demo.git']);
    const token = 's3cret-token';
    const restore = hostFetch([[`url.${bare}.insteadOf`, `https://oauth2:${token}@gitlab.example/group/demo.git`]]);
    try {
      const app = await boot(root, undefined, { gitlab: 'https://gitlab.example', gitlabToken: token });
      try {
        await seedRequirements(app, 'PROJ-17');
        const checkouts = app.get<Repository<CheckoutEntity>>(getRepositoryToken(CheckoutEntity));
        await checkouts.save(
          checkouts.create({ name: 'demo', path: clone, origin: git(clone, ['remote', 'get-url', 'origin']) }),
        );
        const result = await app.get(PipelineService).step('prepare', 'PROJ-17');
        expect(result.exitCode).toBe(0);
        expect(result.message).not.toContain(token);
        const worktree = join(root, 'worktrees', 'PROJ-17', 'demo');
        expect(git(worktree, ['rev-parse', 'HEAD'])).toBe(tip);
        expect(git(worktree, ['rev-parse', 'HEAD'])).not.toBe(stale);
        expect(git(clone, ['rev-parse', 'origin/main'])).toBe(tip);
        expect(git(clone, ['config', '--local', '--list'])).not.toContain(token);
        expect(readFileSync(join(clone, '.git', 'FETCH_HEAD'), 'utf8')).not.toContain(token);
        expect(readFileSync(join(clone, '.git', 'logs', 'refs', 'remotes', 'origin', 'main'), 'utf8')).not.toContain(
          token,
        );
        expect(existsSync(join(worktree, 'NEXT'))).toBe(true);
      } finally {
        await app.close();
      }
    } finally {
      restore();
    }
  });

  it('fails an ssh origin when the token is missing and creates no worktree', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-prepare-ssh-token-'));
    const clone = repoWithMain(root, 'clone');
    git(clone, ['remote', 'set-url', 'origin', 'git@gitlab.example:group/demo.git']);
    const app = await boot(root, undefined, { gitlab: 'https://gitlab.example' });
    try {
      await seedRequirements(app, 'PROJ-17');
      const checkouts = app.get<Repository<CheckoutEntity>>(getRepositoryToken(CheckoutEntity));
      await checkouts.save(
        checkouts.create({ name: 'demo', path: clone, origin: git(clone, ['remote', 'get-url', 'origin']) }),
      );
      const result = await app.get(PipelineService).step('prepare', 'PROJ-17');
      expect(result.exitCode).toBe(1);
      expect(result.message).toContain('demo prepare failed: GITLAB_TOKEN is missing');
      expect(result.message).not.toContain('rebase failed');
      expect(existsSync(join(root, 'worktrees', 'PROJ-17', 'demo'))).toBe(false);
    } finally {
      await app.close();
    }
  });

  it('waits with a next try when the fetch ends without the host answer, and redacts the token', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-prepare-redact-'));
    const clone = repoWithMain(root, 'clone');
    const stale = git(clone, ['rev-parse', 'origin/main']);
    git(clone, ['remote', 'set-url', 'origin', 'git@gitlab.example:group/demo.git']);
    const token = 's3cret-token';
    const restore = hostFetch([
      [`url.https://127.0.0.1:1/${token}/demo.git.insteadOf`, `https://oauth2:${token}@gitlab.example/group/demo.git`],
    ]);
    // The host API read answers, and the backoff sleeps are 0 ms (set after boot, which draws ids), so the fetch ends in the code host wait.
    jest.spyOn(RunHosts.prototype, 'readerFor').mockReturnValue(() => Promise.resolve());
    try {
      const app = await boot(root, undefined, { gitlab: 'https://gitlab.example', gitlabToken: token });
      try {
        await seedRequirements(app, 'PROJ-21');
        const checkouts = app.get<Repository<CheckoutEntity>>(getRepositoryToken(CheckoutEntity));
        await checkouts.save(
          checkouts.create({ name: 'demo', path: clone, origin: git(clone, ['remote', 'get-url', 'origin']) }),
        );
        jest.spyOn(Math, 'random').mockReturnValue(0);
        const result = await app.get(PipelineService).step('prepare', 'PROJ-21');
        expect(result.message).toContain('gitlab.example did not answer');
        expect(result.message).toContain('unable to access');
        expect(result.message).toContain('***');
        expect(result.message).toContain('next try at');
        expect(result.message).not.toContain(token);
        expect(existsSync(join(root, 'worktrees', 'PROJ-21', 'demo'))).toBe(false);
        expect(git(clone, ['rev-parse', 'origin/main'])).toBe(stale);
        expect(git(clone, ['config', '--local', '--list'])).not.toContain(token);
      } finally {
        await app.close();
      }
    } finally {
      jest.restoreAllMocks();
      restore();
    }
  });

  it('detaches at HEAD when the checkout has no origin', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-prepare-head-'));
    const clone = join(root, 'clone');
    git(root, ['init', '-b', 'main', clone]);
    commitFile(clone, 'README', 'base\n', 'base');
    const head = git(clone, ['rev-parse', 'HEAD']);
    const app = await boot(root);
    try {
      await seedRequirements(app, 'PROJ-22');
      const checkouts = app.get<Repository<CheckoutEntity>>(getRepositoryToken(CheckoutEntity));
      await checkouts.save(checkouts.create({ name: 'demo', path: clone, origin: '' }));
      const result = await app.get(PipelineService).step('prepare', 'PROJ-22');
      expect(result.exitCode).toBe(0);
      const worktree = join(root, 'worktrees', 'PROJ-22', 'demo');
      expect(git(worktree, ['rev-parse', 'HEAD'])).toBe(head);
      expect(git(worktree, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('HEAD');
    } finally {
      await app.close();
    }
  });

  it('fails a checkout that is not a git repository', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-prepare-bad-'));
    const app = await boot(root);
    try {
      await seedRequirements(app, 'PROJ-10');
      const checkouts = app.get<Repository<CheckoutEntity>>(getRepositoryToken(CheckoutEntity));
      await checkouts.save(checkouts.create({ name: '../nope', path: join(root, 'missing') }));
      const result = await app.get(PipelineService).step('prepare', 'PROJ-10');
      expect(result.exitCode).toBe(1);
      expect(result.message).toContain('checkout name is invalid');
      expect(existsSync(join(root, 'nope'))).toBe(false);
      const run = await app.get(RunRepository).findRun('PROJ-10');
      expect(run?.status).toBe('failed');
      expect(run?.ownerPid).toBeNull();
    } finally {
      await app.close();
    }
  });

  it('retries the checkout that failed and leaves the one that succeeded', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-prepare-partial-'));
    const alpha = repoWithMain(root, 'alpha');
    const beta = join(root, 'beta');
    mkdirSync(beta);
    const app = await boot(root);
    try {
      await seedRequirements(app, 'PROJ-11');
      const checkouts = app.get<Repository<CheckoutEntity>>(getRepositoryToken(CheckoutEntity));
      await checkouts.save(
        checkouts.create({ name: 'alpha', path: alpha, origin: git(alpha, ['remote', 'get-url', 'origin']) }),
      );
      await checkouts.save(checkouts.create({ name: 'beta', path: beta }));
      const pipeline = app.get(PipelineService);
      const first = await pipeline.step('prepare', 'PROJ-11');
      expect(first.exitCode).toBe(1);
      expect(first.message).toContain('beta is not a git checkout');
      expect(existsSync(join(root, 'worktrees', 'PROJ-11', 'alpha'))).toBe(true);
      const failed = await app.get(RunRepository).findRun('PROJ-11');
      expect(failed?.status).toBe('failed');
      expect(failed?.currentStep).toBe('prepare');

      await checkouts.update(
        { name: 'beta' },
        { origin: git(repoWithMain(root, 'beta'), ['remote', 'get-url', 'origin']) },
      );
      const second = await pipeline.step('prepare', 'PROJ-11');
      expect(second.exitCode).toBe(0);
      expect(existsSync(join(root, 'worktrees', 'PROJ-11', 'beta'))).toBe(true);
      expect(
        git(alpha, ['worktree', 'list'])
          .split('\n')
          .filter((line) => line.includes('worktrees')),
      ).toHaveLength(1);
      const run = await app.get(RunRepository).findRun('PROJ-11');
      expect(run?.currentStep).toBe('research');
      expect(run?.ownerPid).toBeNull();
    } finally {
      await app.close();
    }
  });

  it('moves a clean worktree to the new origin/main and refuses a dirty one', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-prepare-align-'));
    const clone = repoWithMain(root, 'clone');
    git(clone, ['checkout', '-b', 'dirty']);
    await writeFile(join(clone, 'local.txt'), 'noise\n');
    const publisher = join(root, 'publisher');
    git(root, ['clone', join(root, 'clone.git'), publisher]);
    const app = await boot(root);
    try {
      await seedRequirements(app, 'PROJ-12');
      const checkouts = app.get<Repository<CheckoutEntity>>(getRepositoryToken(CheckoutEntity));
      await checkouts.save(
        checkouts.create({ name: 'demo', path: clone, origin: git(clone, ['remote', 'get-url', 'origin']) }),
      );
      const pipeline = app.get(PipelineService);
      expect((await pipeline.step('prepare', 'PROJ-12')).exitCode).toBe(0);
      const worktree = join(root, 'worktrees', 'PROJ-12', 'demo');
      await writeFile(join(worktree, 'note.txt'), 'keep\n');
      commitFile(publisher, 'NEXT', 'next\n', 'next');
      git(publisher, ['push', 'origin', 'main']);
      const blocked = await pipeline.step('prepare', 'PROJ-12');
      expect(blocked.exitCode).toBe(1);
      expect(blocked.message).toContain('demo worktree is dirty');
      expect(existsSync(join(worktree, 'note.txt'))).toBe(true);
      expect(git(clone, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('dirty');
      const paused = await app.get(RunRepository).findRun('PROJ-12');
      expect(paused?.currentStep).toBe('research');
      expect(paused?.status).toBe('waiting');

      rmSync(join(worktree, 'note.txt'));
      const moved = await pipeline.step('prepare', 'PROJ-12');
      expect(moved.exitCode).toBe(0);
      expect((await app.get(RunRepository).findRun('PROJ-12'))?.currentStep).toBe('research');
      expect(git(worktree, ['rev-parse', 'HEAD'])).toBe(git(clone, ['rev-parse', 'origin/main']));
      expect(existsSync(join(worktree, 'NEXT'))).toBe(true);
      expect(existsSync(join(clone, 'NEXT'))).toBe(false);
      expect(git(clone, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('dirty');
    } finally {
      await app.close();
    }
  });

  it('replaces an empty leftover directory and does not rewind a later step', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-prepare-later-'));
    const clone = repoWithMain(root, 'clone');
    mkdirSync(join(root, 'worktrees', 'PROJ-13', 'demo'), { recursive: true });
    const app = await boot(root);
    try {
      await seedRequirements(app, 'PROJ-13');
      const runs = app.get(RunRepository);
      const run = await runs.findRun('PROJ-13');
      if (!run) {
        throw new Error('run is missing');
      }
      run.currentStep = 'branch';
      run.status = 'waiting';
      await storeRun(runs, run);
      const documents = app.get<Repository<DocumentEntity>>(getRepositoryToken(DocumentEntity));
      await documents.save(
        documents.create({
          runId: run.id,
          stepStatId: 0,
          kind: 'repos',
          attempt: 1,
          body: '{}\n',
          path: '',
          createdAt: new Date().toISOString(),
        }),
      );
      const checkouts = app.get<Repository<CheckoutEntity>>(getRepositoryToken(CheckoutEntity));
      await checkouts.save(
        checkouts.create({ name: 'demo', path: clone, origin: git(clone, ['remote', 'get-url', 'origin']) }),
      );
      const result = await app.get(PipelineService).step('prepare', 'PROJ-13');
      expect(result.exitCode).toBe(0);
      expect(git(join(root, 'worktrees', 'PROJ-13', 'demo'), ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('HEAD');
      const kept = await runs.findRun('PROJ-13');
      expect(kept?.currentStep).toBe('branch');
      expect(kept?.status).toBe('waiting');
    } finally {
      await app.close();
    }
  });
});
