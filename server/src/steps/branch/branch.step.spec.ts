import 'reflect-metadata';
import type { TestingModule } from '@nestjs/testing';
import { storeOrigins } from '../../testing/stored-origins.spec-helpers';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource, type Repository } from 'typeorm';
import { SwarmloopConfigModule } from '../../config/config.module';
import { writeEnvOverrides } from '../../testing/env.spec-helpers';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { NOW } from '../../history/backlog/backlog.repository.spec-helpers';
import { DocumentEntity, RunEntity } from '../../history/entities';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { WorkspaceGuard } from '../../pipeline/lifecycle/workspace-guard';
import { CheckoutService } from '../shared/git-work/checkout.service';
import { AGENT_RUNNER } from '../../agent/run/runner';
import { PipelineModule } from '../../pipeline/pipeline.module';
import { git } from '../../testing/git-fixture';
import { seedMigratedDatabase } from '../../testing/migrated-database.spec-helpers';
import { PipelineService } from '../../pipeline/pipeline.service';
import { PASTE_READER } from '../../integrations/linked-pages/paste-page.reader';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { ARTIFACTS } from '../contract/artifacts';
import { installOriginHook } from '../../testing/fakes/fake-host-rules';
import { resultAnswer } from '../../testing/result-answer';
import { result } from '../plan/plan.step.spec-helpers';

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

  it('names the refused branch of the second repository of a split run with the rule the first answer gave', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-branch-rule-'));
    const demo = repoWithMain(root, 'demo');
    const other = repoWithMain(root, 'other');
    const demoTree = addDetached(demo, join(root, 'worktrees', 'PROJ-40', 'demo'));
    addDetached(other, join(root, 'worktrees', 'PROJ-40', 'other'));
    installOriginHook(join(root, 'demo.git'), 'main', { branch: WORK_RULE });
    installOriginHook(join(root, 'other.git'), 'main', { branch: FEATURE_RULE });
    const app = await boot(root, answering(answerWith({ branch: 'work/{slug}' }), answerWith({})));
    try {
      await seed(app, 'PROJ-40', 'demo\nother\n', 'Ship the field');
      await asEpic(app, 'PROJ-40');
      await app.get(PipelineService).step('branch', 'PROJ-40');
      expect(git(demoTree, ['branch', '--show-current'])).toBe('work/ship-the-field');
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

  it('makes and pushes the branch of a split run only in its written repository', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-branch-read-only-'));
    const demo = repoWithMain(root, 'demo');
    const api = repoWithMain(root, 'api');
    const demoTree = addDetached(demo, join(root, 'worktrees', 'PROJ-36', 'demo'));
    const apiTree = addDetached(api, join(root, 'worktrees', 'PROJ-36', 'api'));
    const app = await boot(root);
    try {
      await seed(app, 'PROJ-36', 'demo\napi\n', 'Ship the field');
      await asEpic(app, 'PROJ-36');
      await markReadOnly(app, 'PROJ-36', ['api']);
      expect((await app.get(PipelineService).step('branch', 'PROJ-36')).exitCode).toBe(0);
      expect(git(demoTree, ['branch', '--show-current'])).toBe('feature/PROJ-36-ship-the-field');
      expect(git(join(root, 'demo.git'), ['branch', '--list', 'feature/PROJ-36-ship-the-field'])).toContain(
        'feature/PROJ-36',
      );
      expect(git(apiTree, ['branch', '--show-current'])).toBe('');
      expect(git(join(root, 'api.git'), ['branch', '--list', 'feature/PROJ-36-ship-the-field'])).toBe('');
    } finally {
      await app.close();
    }
  });

  it('puts a read-only copy the branch step left out back on the branch once it is written again, and keeps a copy a person detaches', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-branch-written-again-'));
    const demo = repoWithMain(root, 'demo');
    const api = repoWithMain(root, 'api');
    addDetached(demo, join(root, 'worktrees', 'PROJ-37', 'demo'));
    const apiTree = addDetached(api, join(root, 'worktrees', 'PROJ-37', 'api'));
    const app = await boot(root);
    try {
      await seed(app, 'PROJ-37', 'demo\napi\n', 'Ship the field');
      await markReadOnly(app, 'PROJ-37', ['api']);
      expect((await app.get(PipelineService).step('branch', 'PROJ-37')).exitCode).toBe(0);
      expect(git(apiTree, ['branch', '--show-current'])).toBe('');

      await markReadOnly(app, 'PROJ-37', []);
      const run = await app.get(RunRepository).findRun('PROJ-37');
      if (!run) {
        throw new Error('run is missing');
      }
      await app.get(WorkspaceGuard).ensure(run);
      expect(git(apiTree, ['branch', '--show-current'])).toBe('feature/PROJ-37-ship-the-field');

      git(apiTree, ['checkout', '--detach']);
      writeFileSync(join(apiTree, 'mine.txt'), 'mine\n');
      await app.get(WorkspaceGuard).ensure(run);
      expect(existsSync(join(apiTree, 'mine.txt'))).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('discards the throwaway changes of a copy recorded as read only once its repository is written, then puts it on the branch', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-branch-discard-'));
    const demo = repoWithMain(root, 'demo');
    const tree = addDetached(demo, join(root, 'worktrees', 'PROJ-38', 'demo'));
    const app = await boot(root);
    try {
      await seed(app, 'PROJ-38', 'demo\n', 'Ship the field');
      await app.get(CheckoutService).recordScratch(tree, true);
      writeFileSync(join(tree, 'README'), 'edited\n');
      writeFileSync(join(tree, 'scratch.txt'), 'new\n');
      expect((await app.get(PipelineService).step('branch', 'PROJ-38')).exitCode).toBe(0);
      expect(git(tree, ['branch', '--show-current'])).toBe('feature/PROJ-38-ship-the-field');
      expect(readFileSync(join(tree, 'README'), 'utf8')).toBe('demo\n');
      expect(existsSync(join(tree, 'scratch.txt'))).toBe(false);
    } finally {
      await app.close();
    }
  });

  it('refuses a dirty worktree by the path of a changed file the run did not write, even one its plan result drew', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-branch-dirty-'));
    const demo = repoWithMain(root, 'demo', SCREENS_MANIFEST);
    const tree = addDetached(demo, join(root, 'worktrees', 'PROJ-40', 'demo'));
    const app = await boot(root);
    try {
      await seed(app, 'PROJ-40', 'demo\n', 'Ship the field');
      const run = await app.get(RunRepository).findRun('PROJ-40');
      const html = '<html>Home</html>';
      const planResult = ARTIFACTS.planResult.format({
        summary: [],
        plan: ['draw it - files: a - proof: b'],
        questions: [],
        tasks: [],
        contract: [],
        keep: [],
        drawings: [{ page: 'home', html }],
      });
      await app.get(DocumentRepository).putDocument(run!, ARTIFACTS.planResult.kind, planResult);
      writeFileSync(join(tree, 'home.html'), html);
      const result = await app.get(PipelineService).step('branch', 'PROJ-40');
      expect(result.exitCode).toBe(1);
      expect(result.message).toContain('demo worktree is dirty: home.html');
      expect(git(tree, ['branch', '--show-current'])).toBe('');
    } finally {
      await app.close();
    }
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

const WORK_RULE = { pattern: '^work/', message: 'branch name must start with work/' };
const FEATURE_RULE = { pattern: '^feature/', message: 'branch name must start with feature/' };

const SUBTASKS = JSON.stringify([
  {
    id: 'T1',
    title: 'Task',
    description: 'Do it.',
    depends: [],
    files: ['src/a.ts'],
    proof: 'a.spec.ts',
    status: 'waiting',
  },
]);

/** The implement agent's answer to a refusal: the change again, and the rule the refusal names. */
function answerWith(gitRules: Record<string, string>): string {
  return resultAnswer('Answered.', { change: { type: 'feat', subject: 'Ship the field' }, gitRules });
}

/** The implement agent answers each question with the next of the given answers, in the order they are asked. */
function answering(...answers: string[]): { run: () => Promise<unknown> } {
  return { run: () => Promise.resolve(result(answers.shift() ?? '')) };
}

/** Makes the run an epic with one planned subtask, so its branch step pushes every repository before the subtask starts. */
async function asEpic(app: TestingModule, key: string): Promise<void> {
  const runs = app.get(RunRepository);
  const run = (await runs.findRun(key))!;
  run.epicAt = '2026-01-01T00:00:00.000Z';
  await storeRun(runs, run);
  await app.get(DocumentRepository).putDocument(run, ARTIFACTS.subtasks.kind, SUBTASKS);
}

/** Links the run to a backlog of the two repositories `demo` and `api`, marking `readOnly` as read only. */
async function markReadOnly(app: TestingModule, key: string, readOnly: string[]): Promise<void> {
  const backlogs = app.get(BacklogRepository);
  const existing = await backlogs.storedBacklog('swarmloop');
  const backlog = await backlogs.saveBacklog({
    id: existing?.record.id,
    name: 'swarmloop',
    owner: 'ada',
    repositories: ['demo', 'api'],
    readOnly,
    mergeMode: 'ok',
    paused: false,
    createdAt: NOW,
  });
  await app.get(DataSource).manager.update(RunEntity, { key }, { backlogId: backlog.id });
}

async function boot(
  root: string,
  runner: { run: () => Promise<unknown> } = { run: jest.fn() },
): Promise<TestingModule> {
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
    .useValue(runner)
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

/** A project with screens, whose plan may draw a page: a drawn file is carried onto the branch only when the screens name it. */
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
