import 'reflect-metadata';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { StepStatEntity } from '../../history/entities';
import { CheckoutRepository } from '../../history/accounts/checkout.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import { PipelineService } from '../../pipeline/pipeline.service';
import { RunRepository } from '../../history/runs/run.repository';
import { VisitRepository } from '../../history/visits/visit.repository';
import { FlowRepository } from '../../history/documents/flow.repository';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { seedBacklog, task } from '../../history/backlog/backlog.repository.spec-helpers';
import { CI_SKIPPED } from './commit.step';
import { featureWorktree } from '../../testing/runs.spec-helpers';
import { boot, featureTree, git, hostPush, seed } from './commit.step.spec-helpers';

describe('commit step', () => {
  it('commits and pushes GitHub and GitLab CI files without a separate permission flag', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-commit-ci-files-'));
    const tree = featureTree(root, 'PROJ-149');
    const github = '.github/workflows/ci.yml';
    const gitlab = '.gitlab-ci.yml';
    mkdirSync(join(tree, '.github', 'workflows'), { recursive: true });
    writeFileSync(join(tree, github), 'name: checks\non: pull_request\n');
    writeFileSync(join(tree, gitlab), 'test:\n  script: echo test\n');
    writeFileSync(join(tree, '.env'), 'TOKEN=secret\n');
    const app = await boot(root);
    try {
      await seed(app, 'PROJ-149');
      const done = await app.get(PipelineService).step('commit', 'PROJ-149');
      expect(done.exitCode).toBe(0);
      expect(git(tree, ['show', `HEAD:${github}`])).toBe('name: checks\non: pull_request');
      expect(git(tree, ['show', `HEAD:${gitlab}`])).toBe('test:\n  script: echo test');
      expect(git(tree, ['show', '--name-only', '--format=', 'HEAD'])).not.toContain('.env');
      expect(git(tree, ['rev-parse', 'HEAD'])).toBe(git(tree, ['rev-parse', 'origin/feature/PROJ-149-ship-the-field']));
      expect((await app.get(RunRepository).findRun('PROJ-149'))?.currentStep).toBe('merge-request');
    } finally {
      await app.close();
    }
  });

  it('commits and pushes when ci is selected and origin exists', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-commit-list-'));
    const tree = featureTree(root, 'PROJ-100');
    writeFileSync(join(tree, 'src', 'field.ts'), 'export const field = 1;\n');
    writeFileSync(join(tree, 'src', 'readme.ts'), 'export const readme = 2;\n');
    writeFileSync(join(tree, '.env'), 'TOKEN=secret\n');
    const app = await boot(root);
    try {
      await seed(app, 'PROJ-100');
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      const seeded = await runs.findRun('PROJ-100');
      if (!seeded) {
        throw new Error('run is missing');
      }
      await documents.putDocument(seeded, 'ci_skip', `${CI_SKIPPED}\n`);
      const pushed = await app.get(PipelineService).step('commit', 'PROJ-100');
      expect(pushed.exitCode).toBe(0);
      expect(pushed.message).toContain('src/field.ts');
      expect(pushed.message).toContain('src/readme.ts');
      expect(pushed.message).not.toContain('.env');
      expect(git(tree, ['rev-list', '--count', 'HEAD'])).toBe('2');
      expect(git(tree, ['show', '--name-only', '--format=', 'HEAD'])).not.toContain('.env');
      expect(existsSync(join(tree, '.env'))).toBe(true);
      expect(git(tree, ['rev-parse', 'HEAD'])).toBe(git(tree, ['rev-parse', 'origin/feature/PROJ-100-ship-the-field']));
      const run = await runs.findRun('PROJ-100');
      expect(run?.currentStep).toBe('merge-request');
      expect(run?.status).toBe('waiting');
      expect(await documents.latestBody('PROJ-100', 'ci_skip')).toContain(CI_SKIPPED);
    } finally {
      await app.close();
    }
  });

  it('commits when the repository pre-commit hook refuses', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-commit-hook-'));
    const tree = featureTree(root, 'PROJ-114');
    writeFileSync(join(tree, 'src', 'field.ts'), 'export const field = 1;\n');
    const hooks = join(tree, '.githooks');
    mkdirSync(hooks);
    writeFileSync(join(hooks, 'pre-commit'), '#!/bin/sh\necho pre-commit refused >&2\nexit 1\n');
    chmodSync(join(hooks, 'pre-commit'), 0o755);
    git(tree, ['config', 'core.hooksPath', '.githooks']);
    const app = await boot(root);
    try {
      await seed(app, 'PROJ-114');
      const pushed = await app.get(PipelineService).step('commit', 'PROJ-114');
      expect(pushed.exitCode).toBe(0);
      expect(pushed.message).not.toContain('pre-commit refused');
      expect(git(tree, ['rev-list', '--count', 'HEAD'])).toBe('2');
      expect(git(tree, ['show', '--name-only', '--format=', 'HEAD'])).toContain('src/field.ts');
    } finally {
      await app.close();
    }
  });

  it('still waits for a person when ci was not selected', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-commit-wait-'));
    const tree = featureTree(root, 'PROJ-108');
    writeFileSync(join(tree, 'src', 'field.ts'), 'export const field = 1;\n');
    const app = await boot(root);
    try {
      await seed(app, 'PROJ-108');
      await app.get(FlowRepository).noteFlow('PROJ-108', ['code-review'], null);
      const listed = await app.get(PipelineService).step('commit', 'PROJ-108');
      expect(listed.exitCode).toBe(0);
      expect(listed.message).toContain('src/field.ts');
      expect(git(tree, ['rev-list', '--count', 'HEAD'])).toBe('1');
      const run = await app.get(RunRepository).findRun('PROJ-108');
      expect(run?.currentStep).toBe('commit');
      expect(run?.status).toBe('waiting');
    } finally {
      await app.close();
    }
  });

  it('skips the push when the checkout stores no origin, whatever git shows', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-commit-stored-'));
    const tree = featureTree(root, 'PROJ-110');
    writeFileSync(join(tree, 'src', 'field.ts'), 'export const field = 1;\n');
    const app = await boot(root);
    try {
      await seed(app, 'PROJ-110');
      await app.get(CheckoutRepository).saveCheckout('demo', '', '');
      const committed = await app.get(PipelineService).step('commit', 'PROJ-110');
      expect(committed.exitCode).toBe(0);
      expect(committed.message).toContain(CI_SKIPPED);
      expect(git(tree, ['ls-remote', 'origin', 'refs/heads/feature/PROJ-110-ship-the-field'])).toBe('');
    } finally {
      await app.close();
    }
  });

  it('commits locally and leaves the push for later when origin is missing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-commit-local-'));
    const tree = featureTree(root, 'PROJ-109');
    writeFileSync(join(tree, 'src', 'field.ts'), 'export const field = 1;\n');
    writeFileSync(join(tree, '.env'), 'TOKEN=secret\n');
    git(tree, ['remote', 'remove', 'origin']);
    const app = await boot(root);
    try {
      await seed(app, 'PROJ-109');
      const committed = await app.get(PipelineService).step('commit', 'PROJ-109');
      expect(committed.exitCode).toBe(0);
      expect(committed.message).toContain(CI_SKIPPED);
      expect(committed.message).toContain('src/field.ts');
      expect(committed.message).not.toContain('.env');
      expect(git(tree, ['rev-list', '--count', 'HEAD'])).toBe('2');
      expect(git(tree, ['show', '--name-only', '--format=', 'HEAD'])).not.toContain('.env');
      expect(existsSync(join(tree, '.env'))).toBe(true);
      expect(await app.get(DocumentRepository).latestBody('PROJ-109', 'ci_skip')).toContain(CI_SKIPPED);
      const skipped = await app.get(PipelineService).runThrough('PROJ-109');
      expect(skipped.exitCode).toBe(0);
      expect(skipped.message).toContain(CI_SKIPPED);
      const run = await app.get(RunRepository).findRun('PROJ-109');
      expect(run?.currentStep).toBe('done');
      expect(run?.status).toBe('done');
      const stats = await app.get(VisitRepository).listStats(run?.id ?? 0);
      expect(stats.some((stat) => stat.step === 'pipeline' && stat.status === 'skipped')).toBe(true);
      expect(stats.some((stat) => stat.step === 'merge-request' && stat.status === 'done')).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('commits files that showed up after an earlier commit', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-commit-later-'));
    const tree = featureTree(root, 'PROJ-115');
    writeFileSync(join(tree, 'src', 'field.ts'), 'export const field = 1;\n');
    const app = await boot(root);
    try {
      await seed(app, 'PROJ-115');
      const runs = app.get(RunRepository);
      const first = await app.get(PipelineService).step('commit', 'PROJ-115');
      expect(first.exitCode).toBe(0);
      expect(git(tree, ['rev-list', '--count', 'HEAD'])).toBe('2');
      const run = await runs.findRun('PROJ-115');
      if (!run) {
        throw new Error('run is missing');
      }
      run.status = 'waiting';
      run.currentStep = 'commit';
      await storeRun(runs, run);
      writeFileSync(join(tree, 'src', 'extra.ts'), 'export const extra = 1;\n');
      const second = await app.get(PipelineService).step('commit', 'PROJ-115');
      expect(second.exitCode).toBe(0);
      expect(second.message).toContain('src/extra.ts');
      expect(git(tree, ['rev-list', '--count', 'HEAD'])).toBe('3');
      expect(git(tree, ['show', '--name-only', '--format=', 'HEAD'])).toContain('src/extra.ts');
    } finally {
      await app.close();
    }
  });

  it('does not create a second commit when the paths are already committed', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-commit-again-'));
    const tree = featureTree(root, 'PROJ-102');
    writeFileSync(join(tree, 'src', 'field.ts'), 'export const field = 1;\n');
    const app = await boot(root);
    try {
      await seed(app, 'PROJ-102');
      const remote = git(tree, ['remote', 'get-url', 'origin']);
      git(tree, ['remote', 'set-url', 'origin', join(root, 'missing.git')]);
      const failed = await app.get(PipelineService).step('commit', 'PROJ-102');
      expect(failed.exitCode).toBe(1);
      expect(failed.message).toContain('push failed');
      expect(git(tree, ['rev-list', '--count', 'HEAD'])).toBe('2');
      git(tree, ['remote', 'set-url', 'origin', remote]);
      const again = await app.get(PipelineService).step('commit', 'PROJ-102');
      expect(again.exitCode).toBe(0);
      expect(git(tree, ['rev-list', '--count', 'HEAD'])).toBe('2');
      expect(git(tree, ['rev-parse', 'HEAD'])).toBe(git(tree, ['rev-parse', 'origin/feature/PROJ-102-ship-the-field']));
      expect((await app.get(RunRepository).findRun('PROJ-102'))?.currentStep).toBe('merge-request');
    } finally {
      await app.close();
    }
  });

  it('retries its own path list when a restart cut it and the run was relaunched from waiting', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-commit-relaunch-'));
    const tree = featureTree(root, 'PROJ-107');
    writeFileSync(join(tree, 'src', 'field.ts'), 'export const field = 1;\n');
    const app = await boot(root);
    try {
      await seed(app, 'PROJ-107');
      const remote = git(tree, ['remote', 'get-url', 'origin']);
      git(tree, ['remote', 'set-url', 'origin', join(root, 'missing.git')]);
      const failed = await app.get(PipelineService).step('commit', 'PROJ-107');
      expect(failed.exitCode).toBe(1);
      git(tree, ['remote', 'set-url', 'origin', remote]);
      const runs = app.get(RunRepository);
      const run = await runs.findRun('PROJ-107');
      if (!run) {
        throw new Error('run is missing');
      }
      run.status = 'waiting';
      await storeRun(runs, run);
      await app.get(DocumentRepository).putDocument(run, 'commit', 'demo\tsrc/field.ts\n');
      writeFileSync(join(tree, 'src', 'extra.ts'), 'export const extra = 1;\n');

      const again = await app.get(PipelineService).step('commit', 'PROJ-107');

      expect(again.exitCode).toBe(0);
      expect(git(tree, ['rev-list', '--count', 'HEAD'])).toBe('2');
      expect(git(tree, ['rev-parse', 'HEAD'])).toBe(git(tree, ['rev-parse', 'origin/feature/PROJ-107-ship-the-field']));
    } finally {
      await app.close();
    }
  });

  it('retries its own path list when a planned restart cut it and stored the visit interrupted', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-commit-planned-'));
    const tree = featureTree(root, 'PROJ-108');
    writeFileSync(join(tree, 'src', 'field.ts'), 'export const field = 1;\n');
    const app = await boot(root);
    try {
      await seed(app, 'PROJ-108');
      const remote = git(tree, ['remote', 'get-url', 'origin']);
      git(tree, ['remote', 'set-url', 'origin', join(root, 'missing.git')]);
      const failed = await app.get(PipelineService).step('commit', 'PROJ-108');
      expect(failed.exitCode).toBe(1);
      git(tree, ['remote', 'set-url', 'origin', remote]);
      const runs = app.get(RunRepository);
      const run = await runs.findRun('PROJ-108');
      if (!run) {
        throw new Error('run is missing');
      }
      run.status = 'waiting';
      await storeRun(runs, run);
      await app
        .get(DataSource)
        .getRepository(StepStatEntity)
        .update({ runId: run.id, step: 'commit' }, { status: 'interrupted', killReason: 'process died' });
      await app.get(DocumentRepository).putDocument(run, 'commit', 'demo\tsrc/field.ts\n');
      writeFileSync(join(tree, 'src', 'extra.ts'), 'export const extra = 1;\n');

      const again = await app.get(PipelineService).step('commit', 'PROJ-108');

      expect(again.exitCode).toBe(0);
      expect(git(tree, ['rev-list', '--count', 'HEAD'])).toBe('2');
    } finally {
      await app.close();
    }
  });

  it('retries its own path list when a restart cut it and the last commit visit sent work back', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-commit-returned-'));
    const tree = featureTree(root, 'PROJ-109');
    writeFileSync(join(tree, 'src', 'field.ts'), 'export const field = 1;\n');
    const app = await boot(root);
    try {
      await seed(app, 'PROJ-109');
      const remote = git(tree, ['remote', 'get-url', 'origin']);
      git(tree, ['remote', 'set-url', 'origin', join(root, 'missing.git')]);
      const failed = await app.get(PipelineService).step('commit', 'PROJ-109');
      expect(failed.exitCode).toBe(1);
      git(tree, ['remote', 'set-url', 'origin', remote]);
      const runs = app.get(RunRepository);
      const run = await runs.findRun('PROJ-109');
      if (!run) {
        throw new Error('run is missing');
      }
      run.status = 'waiting';
      await storeRun(runs, run);
      await app
        .get(DataSource)
        .getRepository(StepStatEntity)
        .update({ runId: run.id, step: 'commit' }, { status: 'returned' });
      await app.get(DocumentRepository).putDocument(run, 'commit', 'demo\tsrc/field.ts\n');
      writeFileSync(join(tree, 'src', 'extra.ts'), 'export const extra = 1;\n');

      const again = await app.get(PipelineService).step('commit', 'PROJ-109');

      expect(again.exitCode).toBe(0);
      expect(git(tree, ['rev-list', '--count', 'HEAD'])).toBe('2');
    } finally {
      await app.close();
    }
  });

  it('pushes a commit that already exists and does not add another', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-commit-ahead-'));
    const tree = featureTree(root, 'PROJ-105');
    writeFileSync(join(tree, 'src', 'field.ts'), 'export const field = 1;\n');
    git(tree, ['add', 'src/field.ts']);
    git(tree, ['commit', '-m', 'already']);
    const app = await boot(root);
    try {
      await seed(app, 'PROJ-105');
      const pushed = await app.get(PipelineService).step('commit', 'PROJ-105');
      expect(pushed.exitCode).toBe(0);
      expect(pushed.message).not.toContain('nothing to commit');
      expect(git(tree, ['rev-list', '--count', 'HEAD'])).toBe('2');
      expect(git(tree, ['rev-parse', 'HEAD'])).toBe(git(tree, ['rev-parse', 'origin/feature/PROJ-105-ship-the-field']));
    } finally {
      await app.close();
    }
  });

  it('names a missing token when origin is ssh', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-commit-ssh-'));
    const tree = featureTree(root, 'PROJ-110');
    writeFileSync(join(tree, 'src', 'field.ts'), 'export const field = 1;\n');
    git(tree, ['remote', 'set-url', 'origin', 'git@gitlab.example:group/demo.git']);
    const app = await boot(root);
    try {
      await seed(app, 'PROJ-110', 'gitlab');
      const result = await app.get(PipelineService).step('commit', 'PROJ-110');
      expect(result.exitCode).toBe(1);
      expect(result.message).toContain('GITLAB_TOKEN is missing');
      expect(git(tree, ['rev-list', '--count', 'HEAD'])).toBe('2');
    } finally {
      await app.close();
    }
  });

  it('names a missing github token when origin is ssh', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-commit-github-'));
    const tree = featureTree(root, 'PROJ-112');
    writeFileSync(join(tree, 'src', 'field.ts'), 'export const field = 1;\n');
    git(tree, ['remote', 'set-url', 'origin', 'git@github.com:acme/demo.git']);
    const app = await boot(root, 'github');
    try {
      await seed(app, 'PROJ-112', 'github');
      const result = await app.get(PipelineService).step('commit', 'PROJ-112');
      expect(result.exitCode).toBe(1);
      expect(result.message).toContain('GITHUB_TOKEN is missing');
      expect(result.message).not.toContain('GITLAB_TOKEN');
    } finally {
      await app.close();
    }
  });

  it('uses GIT_AUTHOR_* when the repo has no identity', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-commit-author-'));
    const tree = featureTree(root, 'PROJ-111');
    git(tree, ['config', '--unset-all', 'user.email']);
    git(tree, ['config', '--unset-all', 'user.name']);
    writeFileSync(join(tree, 'src', 'field.ts'), 'export const field = 1;\n');
    const previousName = process.env.GIT_AUTHOR_NAME;
    const previousEmail = process.env.GIT_AUTHOR_EMAIL;
    process.env.GIT_AUTHOR_NAME = 'Ada Lovelace';
    process.env.GIT_AUTHOR_EMAIL = 'ada@example.com';
    const app = await boot(root);
    try {
      await seed(app, 'PROJ-111');
      const result = await app.get(PipelineService).step('commit', 'PROJ-111');
      expect(result.exitCode).toBe(0);
      expect(git(tree, ['log', '-1', '--format=%an <%ae>'])).toBe('Ada Lovelace <ada@example.com>');
    } finally {
      if (previousName === undefined) {
        delete process.env.GIT_AUTHOR_NAME;
      } else {
        process.env.GIT_AUTHOR_NAME = previousName;
      }
      if (previousEmail === undefined) {
        delete process.env.GIT_AUTHOR_EMAIL;
      } else {
        process.env.GIT_AUTHOR_EMAIL = previousEmail;
      }
      await app.close();
    }
  });

  it('refuses a protected branch', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-commit-main-'));
    const tree = featureTree(root, 'PROJ-103');
    git(tree, ['switch', 'main']);
    writeFileSync(join(tree, 'src', 'field.ts'), 'export const field = 1;\n');
    const app = await boot(root);
    try {
      await seed(app, 'PROJ-103');
      const result = await app.get(PipelineService).step('commit', 'PROJ-103');
      expect(result.exitCode).toBe(1);
      expect(result.message).toContain('branch is protected');
      expect(git(tree, ['rev-list', '--count', 'HEAD'])).toBe('1');
      expect((await app.get(RunRepository).findRun('PROJ-103'))?.currentStep).toBe('commit');
    } finally {
      await app.close();
    }
  });

  it('pushes a rewritten feature branch with force-with-lease', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-commit-lease-'));
    const tree = featureTree(root, 'PROJ-111');
    const branch = 'feature/PROJ-111-ship-the-field';
    git(tree, ['push', '-u', 'origin', branch]);
    git(tree, ['commit', '--amend', '--no-edit', '--date', '2000-01-02T00:00:00Z']);
    const amended = git(tree, ['rev-parse', 'HEAD']);
    expect(amended).not.toBe(git(tree, ['rev-parse', `origin/${branch}`]));
    const app = await boot(root);
    try {
      await seed(app, 'PROJ-111');
      const pushed = await app.get(PipelineService).step('commit', 'PROJ-111');
      expect(pushed.exitCode).toBe(0);
      expect(git(tree, ['rev-parse', 'HEAD'])).toBe(amended);
      expect(git(tree, ['rev-parse', `origin/${branch}`])).toBe(amended);
    } finally {
      await app.close();
    }
  });

  it('leases the stored feature tip when the push goes to the host url', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-commit-lease-url-'));
    const tree = featureTree(root, 'PROJ-112');
    const branch = 'feature/PROJ-112-ship-the-field';
    const bare = join(root, 'demo.git');
    const token = 'lease-token';
    git(tree, ['push', '-u', 'origin', branch]);
    git(tree, ['commit', '--amend', '--no-edit', '--date', '2000-01-02T00:00:00Z']);
    const amended = git(tree, ['rev-parse', 'HEAD']);
    git(tree, ['remote', 'set-url', 'origin', 'git@gitlab.example:group/demo.git']);
    const restore = hostPush(bare, token);
    try {
      const app = await boot(root, 'gitlab', { baseUrl: 'https://gitlab.example', token });
      try {
        await seed(app, 'PROJ-112', 'gitlab');
        const runs = app.get(RunRepository);
        const documents = app.get(DocumentRepository);
        const seeded = await runs.findRun('PROJ-112');
        if (!seeded) {
          throw new Error('run is missing');
        }
        await documents.putDocument(seeded, 'ci_skip', `${CI_SKIPPED}\n`);
        const pushed = await app.get(PipelineService).step('commit', 'PROJ-112');
        expect(pushed.exitCode).toBe(0);
        expect(git(tree, ['rev-parse', 'HEAD'])).toBe(amended);
        expect(git(bare, ['rev-parse', `refs/heads/${branch}`])).toBe(amended);
        expect((await documents.latestBody('PROJ-112', 'ci_skip'))?.trim() ?? '').toBe('');
      } finally {
        await app.close();
      }
    } finally {
      restore();
    }
  });

  it('does not replace a feature branch that moved past the stored tip', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-commit-lease-moved-'));
    const tree = featureTree(root, 'PROJ-113');
    const branch = 'feature/PROJ-113-ship-the-field';
    const bare = join(root, 'demo.git');
    const token = 'lease-token';
    git(tree, ['push', '-u', 'origin', branch]);
    const stored = git(tree, ['rev-parse', `origin/${branch}`]);
    const other = join(root, 'other');
    git(root, ['clone', bare, other]);
    git(other, ['config', 'user.email', 'dev@example.com']);
    git(other, ['config', 'user.name', 'Dev']);
    git(other, ['switch', '-c', 'extra', `origin/${branch}`]);
    writeFileSync(join(other, 'src', 'remote.ts'), 'export const remote = 1;\n');
    git(other, ['add', 'src/remote.ts']);
    git(other, ['commit', '-m', 'remote']);
    git(other, ['push', 'origin', `HEAD:${branch}`]);
    expect(git(tree, ['rev-parse', `origin/${branch}`])).toBe(stored);
    writeFileSync(join(tree, 'src', 'field.ts'), 'export const field = 1;\n');
    git(tree, ['remote', 'set-url', 'origin', 'git@gitlab.example:group/demo.git']);
    const restore = hostPush(bare, token);
    try {
      const app = await boot(root, 'gitlab', { baseUrl: 'https://gitlab.example', token });
      try {
        await seed(app, 'PROJ-113', 'gitlab');
        const rejected = await app.get(PipelineService).step('commit', 'PROJ-113');
        expect(rejected.exitCode).toBe(1);
        expect(rejected.message).toContain('push failed');
        expect(git(bare, ['rev-parse', `refs/heads/${branch}`])).toBe(git(other, ['rev-parse', 'HEAD']));
      } finally {
        await app.close();
      }
    } finally {
      restore();
    }
  });

  it('commits a staged deletion and a staged rename', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-commit-rename-'));
    const tree = featureTree(root, 'PROJ-120');
    writeFileSync(join(tree, 'src', 'old.ts'), 'export const old = 1;\n');
    git(tree, ['add', 'src/old.ts']);
    git(tree, ['commit', '-m', 'track']);
    git(tree, ['rm', 'src/readme.ts']);
    git(tree, ['mv', 'src/old.ts', 'src/new.ts']);
    const app = await boot(root);
    try {
      await seed(app, 'PROJ-120');
      const committed = await app.get(PipelineService).step('commit', 'PROJ-120');
      expect(committed.exitCode).toBe(0);
      expect(committed.message).not.toContain('pathspec');
      const files = git(tree, ['ls-tree', '-r', '--name-only', 'HEAD']);
      expect(files).toContain('src/new.ts');
      expect(files).not.toContain('src/old.ts');
      expect(files).not.toContain('src/readme.ts');
      expect(readFileSync(join(tree, 'src', 'new.ts'), 'utf8')).toBe('export const old = 1;\n');
      expect(existsSync(join(tree, 'src', 'readme.ts'))).toBe(false);
      expect(existsSync(join(tree, 'src', 'old.ts'))).toBe(false);
      expect(git(tree, ['diff', '--name-status', '--format=', 'HEAD^', 'HEAD'])).toContain('src/readme.ts');
    } finally {
      await app.close();
    }
  });

  it('pushes only the repository it changed, records no pipeline ref for one it only read and lists it as read', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-commit-read-only-'));
    const branch = 'feature/PROJ-141-ship-the-field';
    const changed = featureTree(root, 'PROJ-141');
    const read = featureWorktree(root, 'PROJ-141', 'other').tree;
    git(changed, ['remote', 'set-url', 'origin', 'git@gitlab.example:group/demo.git']);
    git(read, ['remote', 'set-url', 'origin', 'git@gitlab.example:group/other.git']);
    writeFileSync(join(changed, 'src', 'field.ts'), 'export const field = 1;\n');
    const token = 'read-only-token';
    const restoreDemo = hostPush(join(root, 'demo.git'), token);
    const restoreOther = hostPush(join(root, 'other.git'), token, 'group/other');
    try {
      const app = await boot(root, 'gitlab', { baseUrl: 'https://gitlab.example', token });
      try {
        await seed(app, 'PROJ-141', 'gitlab');
        const seeded = await app.get(RunRepository).findRun('PROJ-141');
        await app.get(DocumentRepository).putDocument(seeded!, 'repos', 'demo\nother\n');
        const done = await app.get(PipelineService).step('commit', 'PROJ-141');
        expect(done.exitCode).toBe(0);
        expect(git(join(root, 'demo.git'), ['rev-parse', `refs/heads/${branch}`])).toBe(
          git(changed, ['rev-parse', 'HEAD']),
        );
        expect(git(join(root, 'other.git'), ['branch', '--list', branch])).toBe('');
        const refs = await app.get(DocumentRepository).latestBody('PROJ-141', 'pipeline_ref');
        expect(refs).toContain('project: group/demo');
        expect(refs).not.toContain('group/other');
        expect(await app.get(DocumentRepository).latestBody('PROJ-141', 'delivery')).toBe(
          'demo publishing\nother read\n',
        );
      } finally {
        await app.close();
      }
    } finally {
      restoreOther();
      restoreDemo();
    }
  });

  it('leaves an edit in a read-only repository uncommitted and unpushed, and lists it as read', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-commit-read-only-edit-'));
    const branch = 'feature/PROJ-142-ship-the-field';
    const changed = featureTree(root, 'PROJ-142');
    const read = featureWorktree(root, 'PROJ-142', 'other').tree;
    git(read, ['switch', '--detach']);
    writeFileSync(join(changed, 'src', 'field.ts'), 'export const field = 1;\n');
    writeFileSync(join(read, 'src', 'other.ts'), 'export const other = 1;\n');
    const readBefore = git(read, ['rev-parse', 'HEAD']);
    const app = await boot(root);
    try {
      const backlogs = app.get(BacklogRepository);
      const backlog = await backlogs.saveBacklog({
        ...(await seedBacklog(backlogs)),
        paused: false,
        readOnly: ['other'],
      });
      await backlogs.saveTask(task(backlog.id as number, 'PROJ-142', { key: 'PROJ-142' }));
      await seed(app, 'PROJ-142');
      const seeded = await app.get(RunRepository).findRun('PROJ-142');
      await app.get(DocumentRepository).putDocument(seeded!, 'repos', 'demo\nother\n');
      const done = await app.get(PipelineService).step('commit', 'PROJ-142');
      expect(done.exitCode).toBe(0);
      expect(git(join(root, 'demo.git'), ['rev-parse', `refs/heads/${branch}`])).toBe(
        git(changed, ['rev-parse', 'HEAD']),
      );
      expect(git(read, ['rev-parse', 'HEAD'])).toBe(readBefore);
      expect(git(read, ['status', '--porcelain'])).toContain('src/other.ts');
      expect(git(join(root, 'other.git'), ['branch', '--list', branch])).toBe('');
      expect(await app.get(DocumentRepository).latestBody('PROJ-142', 'delivery')).toBe(
        'demo publishing\nother read\n',
      );
    } finally {
      await app.close();
    }
  });
});
