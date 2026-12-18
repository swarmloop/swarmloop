import 'reflect-metadata';
import type { TestingModule } from '@nestjs/testing';
import { storeOrigins } from '../../testing/stored-origins.spec-helpers';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { Repository } from 'typeorm';
import { SwarmloopConfigModule } from '../../config/config.module';
import { AppConfig } from '../../config/env/env';
import { briefFolderPath } from '../../core/files/brief-folders';
import { attachmentsDir } from '../../history/files/run-paths';
import { writeEnvOverrides } from '../../testing/env.spec-helpers';
import { DocumentEntity } from '../../history/entities';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { AGENT_RUNNER } from '../../agent/run/runner';
import { PipelineModule } from '../../pipeline/pipeline.module';
import { git } from '../../testing/git-fixture';
import { seedMigratedDatabase } from '../../testing/migrated-database.spec-helpers';
import { PipelineService } from '../../pipeline/pipeline.service';
import { PASTE_READER } from '../../integrations/linked-pages/paste-page.reader';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { ARTIFACTS } from '../contract/artifacts';

describe('branch step', () => {
  it('creates the feature branch only in the repos document', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-branch-'));
    const demo = repoWithMain(root, 'demo');
    const other = repoWithMain(root, 'other');
    const demoTree = addDetached(demo, join(root, 'worktrees', 'PROJ-30', 'demo'));
    const otherTree = addDetached(other, join(root, 'worktrees', 'PROJ-30', 'other'));
    const app = await boot(root);
    try {
      await seed(app, 'PROJ-30', 'demo\n', 'Ship the field');
      const result = await app.get(PipelineService).step('branch', 'PROJ-30');
      expect(result.exitCode).toBe(0);
      expect(git(demoTree, ['branch', '--show-current'])).toBe('feature/PROJ-30-ship-the-field');
      expect(git(otherTree, ['branch', '--show-current'])).toBe('');
      expect(git(demo, ['branch', '--show-current'])).toBe('main');
      const run = await app.get(RunRepository).findRun('PROJ-30');
      expect(run?.currentStep).toBe('implement');
      expect(run?.status).toBe('waiting');
    } finally {
      await app.close();
    }
  });

  it('keeps a branch that is already checked out', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-branch-again-'));
    const demo = repoWithMain(root, 'demo');
    const demoTree = addDetached(demo, join(root, 'worktrees', 'vendor-api', 'demo'));
    const app = await boot(root);
    try {
      await seed(app, 'vendor-api', 'demo\n', 'Add plot types');
      await app.get(PipelineService).step('branch', 'vendor-api');
      const again = await app.get(PipelineService).step('branch', 'vendor-api');
      expect(again.exitCode).toBe(0);
      expect(git(demoTree, ['branch', '--show-current'])).toBe('feature/vendor-api-add-plot-types');
      expect((await app.get(RunRepository).findRun('vendor-api'))?.currentStep).toBe('implement');
    } finally {
      await app.close();
    }
  });

  it('starts a branch without work of its own again from the new base', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-branch-base-'));
    const demo = repoWithMain(root, 'demo');
    const demoTree = addDetached(demo, join(root, 'worktrees', 'PROJ-31', 'demo'));
    const app = await boot(root);
    try {
      await seed(app, 'PROJ-31', 'demo\n', 'Ship the field');
      await app.get(PipelineService).step('branch', 'PROJ-31');
      const base = commitOnMain(demo, 'second');
      git(demoTree, ['fetch', 'origin']);
      git(demoTree, ['switch', '--detach', 'origin/main']);
      expect((await app.get(PipelineService).step('branch', 'PROJ-31')).exitCode).toBe(0);
      expect(git(demoTree, ['branch', '--show-current'])).toBe('feature/PROJ-31-ship-the-field');
      expect(git(demoTree, ['rev-parse', 'HEAD'])).toBe(base);
    } finally {
      await app.close();
    }
  });

  it('starts a branch an earlier run left with commits again from the base, and keeps those commits', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-branch-left-'));
    const demo = repoWithMain(root, 'demo');
    const demoTree = addDetached(demo, join(root, 'worktrees', 'PROJ-32', 'demo'));
    const app = await boot(root);
    try {
      await seed(app, 'PROJ-32', 'demo\n', 'Ship the field');
      await app.get(PipelineService).step('branch', 'PROJ-32');
      const earlier = commitIn(demoTree, 'WORK');
      const base = commitOnMain(demo, 'second');
      git(demoTree, ['fetch', 'origin']);
      git(demoTree, ['switch', '--detach', 'origin/main']);
      expect((await app.get(PipelineService).step('branch', 'PROJ-32')).exitCode).toBe(0);
      expect(git(demoTree, ['rev-parse', 'HEAD'])).toBe(base);
      expect(git(demoTree, ['rev-parse', 'refs/swarmloop/earlier/feature/PROJ-32-ship-the-field'])).toBe(earlier);
    } finally {
      await app.close();
    }
  });

  it('keeps the commits of a branch once the run has committed', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-branch-own-'));
    const demo = repoWithMain(root, 'demo');
    const demoTree = addDetached(demo, join(root, 'worktrees', 'PROJ-33', 'demo'));
    const app = await boot(root);
    try {
      await seed(app, 'PROJ-33', 'demo\n', 'Ship the field');
      await app.get(PipelineService).step('branch', 'PROJ-33');
      const work = commitIn(demoTree, 'WORK');
      const run = await app.get(RunRepository).findRun('PROJ-33');
      const documents = app.get<Repository<DocumentEntity>>(getRepositoryToken(DocumentEntity));
      await documents.save(
        documents.create({
          runId: run?.id,
          stepStatId: 0,
          kind: 'pipeline_ref',
          attempt: 1,
          body: `ref: x\nsha: ${work}\n`,
          path: '',
          createdAt: new Date().toISOString(),
        }),
      );
      git(demoTree, ['switch', '--detach', 'origin/main']);
      expect((await app.get(PipelineService).step('branch', 'PROJ-33')).exitCode).toBe(0);
      expect(git(demoTree, ['rev-parse', 'HEAD'])).toBe(work);
    } finally {
      await app.close();
    }
  });

  it('pushes the feature branch of a split run, and only of a split run', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-branch-push-'));
    const demo = repoWithMain(root, 'demo');
    addDetached(demo, join(root, 'worktrees', 'PROJ-34', 'demo'));
    addDetached(demo, join(root, 'worktrees', 'PROJ-35', 'demo'));
    const app = await boot(root);
    try {
      await seed(app, 'PROJ-34', 'demo\n', 'Ship the field');
      await seed(app, 'PROJ-35', 'demo\n', 'Ship the field');
      const documents = app.get<Repository<DocumentEntity>>(getRepositoryToken(DocumentEntity));
      const run = await app.get(RunRepository).findRun('PROJ-34');
      run!.epicAt = '2026-01-01T00:00:00.000Z';
      await storeRun(app.get(RunRepository), run!);
      await documents.save(
        documents.create({
          runId: run?.id,
          stepStatId: 0,
          kind: 'subtasks',
          attempt: 1,
          body: `${JSON.stringify([{ id: 't1', title: 'T', description: '', depends: [], files: [], proof: '', status: 'waiting' }])}\n`,
          path: '',
          createdAt: new Date().toISOString(),
        }),
      );
      expect((await app.get(PipelineService).step('branch', 'PROJ-34')).exitCode).toBe(0);
      expect((await app.get(PipelineService).step('branch', 'PROJ-35')).exitCode).toBe(0);
      const remote = join(root, 'demo.git');
      expect(git(remote, ['branch', '--list', 'feature/PROJ-34-ship-the-field'])).toContain('feature/PROJ-34');
      expect(git(remote, ['rev-parse', 'feature/PROJ-34-ship-the-field'])).toBe(git(demo, ['rev-parse', 'main']));
      expect(git(remote, ['branch', '--list', 'feature/PROJ-35-ship-the-field'])).toBe('');
    } finally {
      await app.close();
    }
  });

  describe('with a mockup the plan drew', () => {
    const HTML = '<html><body>Home</body></html>';
    const MOCKUP = 'design/mockups/home.html';

    /**
     * A run whose plan drew the home mockup into its worktree, still off its branch. `onDisk` is what the worktree
     * holds of it (null: removed), `committed` its HTML on main, and `drew` false when no stored plan result drew it.
     */
    async function drawn(
      prefix: string,
      key: string,
      onDisk: string | null,
      options: { committed?: string; drew?: boolean } = {},
    ): Promise<{ app: TestingModule; tree: string }> {
      const root = await mkdtemp(join(tmpdir(), prefix));
      const demo = repoWithMain(root, 'demo', SCREENS_MANIFEST);
      if (options.committed !== undefined) {
        mkdirSync(join(demo, 'design', 'mockups'), { recursive: true });
        writeFileSync(join(demo, MOCKUP), options.committed);
        git(demo, ['add', '.']);
        git(demo, ['-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', 'commit', '-m', 'mockup']);
        git(demo, ['push', 'origin', 'main']);
      }
      const tree = addDetached(demo, join(root, 'worktrees', key, 'demo'));
      const app = await boot(root);
      await seed(app, key, 'demo\n', 'Ship the field');
      const run = await app.get(RunRepository).findRun(key);
      const plan = {
        summary: [],
        plan: ['draw it - files: a - proof: b'],
        questions: [],
        tasks: [],
        contract: [],
        keep: [],
      };
      const mockups = options.drew === false ? [] : [{ screen: 'home', change: 'new' as const, html: HTML }];
      await app
        .get(DocumentRepository)
        .putDocument(run!, ARTIFACTS.planResult.kind, ARTIFACTS.planResult.format({ ...plan, mockups }));
      if (onDisk === null) {
        rmSync(join(tree, MOCKUP), { force: true });
      } else {
        mkdirSync(join(tree, 'design', 'mockups'), { recursive: true });
        writeFileSync(join(tree, MOCKUP), onDisk);
      }
      return { app, tree };
    }

    /** A later visit of the plan that names an approved picture for home and draws no mockup. */
    async function pictureHome(app: TestingModule, key: string): Promise<void> {
      const run = await app.get(RunRepository).findRun(key);
      const dir = attachmentsDir(app.get(AppConfig), key);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'look.png'), 'png');
      const later = {
        summary: ['pictured'],
        plan: ['build it - files: a - proof: b'],
        questions: [],
        tasks: [],
        contract: [],
        keep: [],
        approvedLooks: [{ page: 'home', picture: `${briefFolderPath('attachments')}/look.png` }],
      };
      await app
        .get(DocumentRepository)
        .putDocument(run!, ARTIFACTS.planResult.kind, ARTIFACTS.planResult.format(later));
    }

    it('carries the mockup onto the feature branch', async () => {
      const { app, tree } = await drawn('swarmloop-branch-mockup-', 'PROJ-40', HTML);
      try {
        const result = await app.get(PipelineService).step('branch', 'PROJ-40');
        expect(result.exitCode).toBe(0);
        expect(git(tree, ['branch', '--show-current'])).toBe('feature/PROJ-40-ship-the-field');
        expect(readFileSync(join(tree, MOCKUP), 'utf8')).toBe(HTML);
        expect((await app.get(RunRepository).findRun('PROJ-40'))?.currentStep).toBe('implement');
      } finally {
        await app.close();
      }
    });

    it('carries a mockup an earlier plan visit drew and a later visit kept', async () => {
      const { app, tree } = await drawn('swarmloop-branch-kept-', 'PROJ-43', HTML);
      try {
        const run = await app.get(RunRepository).findRun('PROJ-43');
        const later = { summary: ['kept'], plan: ['build it - files: a - proof: b'], questions: [], tasks: [] };
        await app
          .get(DocumentRepository)
          .putDocument(
            run!,
            ARTIFACTS.planResult.kind,
            ARTIFACTS.planResult.format({ ...later, contract: [], keep: [] }),
          );
        expect((await app.get(PipelineService).step('branch', 'PROJ-43')).exitCode).toBe(0);
        expect(git(tree, ['branch', '--show-current'])).toBe('feature/PROJ-43-ship-the-field');
        expect(readFileSync(join(tree, MOCKUP), 'utf8')).toBe(HTML);
      } finally {
        await app.close();
      }
    });

    it('still refuses a worktree with a file the run did not write', async () => {
      const { app, tree } = await drawn('swarmloop-branch-stray-', 'PROJ-41', HTML);
      try {
        mkdirSync(join(tree, 'src'));
        writeFileSync(join(tree, 'src', 'stray.ts'), 'export {};\n');
        const result = await app.get(PipelineService).step('branch', 'PROJ-41');
        expect(result.exitCode).toBe(1);
        expect(result.message).toContain('demo worktree is dirty: src/stray.ts');
        expect(git(tree, ['branch', '--show-current'])).toBe('');
      } finally {
        await app.close();
      }
    });

    it('refuses a mockup file whose content the plan did not write', async () => {
      const { app, tree } = await drawn('swarmloop-branch-edited-', 'PROJ-42', '<html>changed by someone</html>');
      try {
        const result = await app.get(PipelineService).step('branch', 'PROJ-42');
        expect(result.exitCode).toBe(1);
        expect(result.message).toContain('demo worktree is dirty: design/mockups/home.html');
        expect(git(tree, ['branch', '--show-current'])).toBe('');
      } finally {
        await app.close();
      }
    });

    it('puts back the earlier drawing of a page the plan now pictures, and takes the branch', async () => {
      const { app, tree } = await drawn('swarmloop-branch-pictured-', 'PROJ-44', HTML);
      try {
        await pictureHome(app, 'PROJ-44');
        const result = await app.get(PipelineService).step('branch', 'PROJ-44');
        expect(result.exitCode).toBe(0);
        expect(git(tree, ['branch', '--show-current'])).toBe('feature/PROJ-44-ship-the-field');
        expect(existsSync(join(tree, MOCKUP))).toBe(false);
      } finally {
        await app.close();
      }
    });

    it('puts back a pictured page drawn before to the committed HTML, whatever the drawing on disk', async () => {
      const { app, tree } = await drawn('swarmloop-branch-restored-', 'PROJ-45', '<html>an older drawing</html>', {
        committed: '<html>committed</html>',
      });
      try {
        await pictureHome(app, 'PROJ-45');
        expect((await app.get(PipelineService).step('branch', 'PROJ-45')).exitCode).toBe(0);
        expect(git(tree, ['branch', '--show-current'])).toBe('feature/PROJ-45-ship-the-field');
        expect(readFileSync(join(tree, MOCKUP), 'utf8')).toBe('<html>committed</html>');
        expect(git(tree, ['status', '--porcelain'])).toBe('');
      } finally {
        await app.close();
      }
    });

    it('takes the branch with the removal of the committed HTML of a pictured page no plan drew', async () => {
      const { app, tree } = await drawn('swarmloop-branch-removed-', 'PROJ-46', null, {
        committed: '<html>committed</html>',
        drew: false,
      });
      try {
        await pictureHome(app, 'PROJ-46');
        expect((await app.get(PipelineService).step('branch', 'PROJ-46')).exitCode).toBe(0);
        expect(git(tree, ['branch', '--show-current'])).toBe('feature/PROJ-46-ship-the-field');
        expect(existsSync(join(tree, MOCKUP))).toBe(false);
      } finally {
        await app.close();
      }
    });

    it('still refuses an edited HTML of a pictured page no plan drew, and any other path, by name', async () => {
      const { app, tree } = await drawn('swarmloop-branch-pictured-edit-', 'PROJ-47', '<html>edited</html>', {
        committed: '<html>committed</html>',
        drew: false,
      });
      try {
        await pictureHome(app, 'PROJ-47');
        mkdirSync(join(tree, 'src'));
        writeFileSync(join(tree, 'src', 'stray.ts'), 'export {};\n');
        const result = await app.get(PipelineService).step('branch', 'PROJ-47');
        expect(result.exitCode).toBe(1);
        expect(result.message).toContain('design/mockups/home.html');
        expect(result.message).toContain('src/stray.ts');
        expect(git(tree, ['branch', '--show-current'])).toBe('');
      } finally {
        await app.close();
      }
    });
  });

  it('stops when a named repo has no worktree', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-branch-missing-'));
    const app = await boot(root);
    try {
      await seed(app, 'PROJ-31', 'missing\n', 'Ship the field');
      const result = await app.get(PipelineService).step('branch', 'PROJ-31');
      expect(result.exitCode).toBe(1);
      expect(result.message).toContain('missing is not a worktree');
      const run = await app.get(RunRepository).findRun('PROJ-31');
      expect(run?.currentStep).toBe('branch');
      expect(run?.status).toBe('failed');
    } finally {
      await app.close();
    }
  });
});

async function boot(root: string): Promise<TestingModule> {
  await writeEnvOverrides(root, {
    REQUIREMENTS_VIA: 'direct',
    GITLAB_BASE_URL: '',
    GITHUB_BASE_URL: '',
    MAX_RETURNS: '3',
    MAX_RUN_USD: '25',
    AGENTS_PLAN: 'cursor:opus-5.5-extra-high',
    AGENTS_IMPLEMENT: 'cursor:grok-4.7',
    AGENTS_REVIEW: 'cursor:opus-5.5-extra-high',
    SWARMLOOP_ROOT: root,
  });
  await seedMigratedDatabase(root);
  const app = await Test.createTestingModule({
    imports: [SwarmloopConfigModule.forRoot(join(root, '.env')), PipelineModule],
  })
    .overrideProvider(PASTE_READER)
    .useValue({ read: jest.fn() })
    .overrideProvider(AGENT_RUNNER)
    .useValue({ run: jest.fn() })
    .compile();
  await storeOrigins(app, root);
  return app;
}

async function seed(app: TestingModule, key: string, repos: string, summary: string): Promise<void> {
  const runs = app.get(RunRepository);
  const seeded = await runs.begin(key, 'branch');
  seeded.status = 'waiting';
  seeded.currentStep = 'branch';
  await storeRun(runs, seeded);
  const documents = app.get<Repository<DocumentEntity>>(getRepositoryToken(DocumentEntity));
  const row = (kind: string, body: string) =>
    documents.create({
      runId: seeded.id,
      stepStatId: 0,
      kind,
      attempt: 1,
      body,
      path: '',
      createdAt: new Date().toISOString(),
    });
  await documents.save(
    row(
      'requirements',
      `${JSON.stringify({
        prompt: `${summary}\n`,
        tickets: [{ key, summary, description: '', acceptanceCriteria: '', comments: [] }],
        epic: null,
        epics: [],
        files: [],
        pages: [],
      })}\n`,
    ),
  );
  await documents.save(row('repos', repos));
}

function addDetached(clone: string, worktree: string): string {
  mkdirSync(join(worktree, '..'), { recursive: true });
  git(clone, ['worktree', 'add', '--detach', worktree, 'origin/main']);
  return worktree;
}

const SCREENS_MANIFEST = JSON.stringify({
  version: 1,
  image: 'node:22',
  screens: {
    serve: 'npm start',
    url: 'http://localhost:3000',
    pages: [{ name: 'home', path: '/', sizes: [{ width: 20, height: 10 }] }],
  },
});

function repoWithMain(root: string, dirName: string, manifest?: string): string {
  const clone = join(root, dirName);
  const remote = join(root, `${dirName}.git`);
  git(root, ['init', '-b', 'main', clone]);
  writeFileSync(join(clone, 'README'), `${dirName}\n`);
  if (manifest) writeFileSync(join(clone, '.swarmloop.json'), manifest);
  git(clone, ['add', '.']);
  git(clone, ['-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', 'commit', '-m', dirName]);
  git(root, ['init', '--bare', remote]);
  git(clone, ['remote', 'add', 'origin', remote]);
  git(clone, ['push', '-u', 'origin', 'main']);
  return clone;
}

function commitIn(tree: string, name: string): string {
  writeFileSync(join(tree, name), `${name}\n`);
  git(tree, ['add', name]);
  git(tree, ['-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', 'commit', '-m', name]);
  return git(tree, ['rev-parse', 'HEAD']);
}

function commitOnMain(clone: string, name: string): string {
  writeFileSync(join(clone, name), `${name}\n`);
  git(clone, ['add', name]);
  git(clone, ['-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', 'commit', '-m', name]);
  git(clone, ['push', 'origin', 'main']);
  return git(clone, ['rev-parse', 'HEAD']);
}
