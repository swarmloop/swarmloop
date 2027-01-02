import 'reflect-metadata';
import { StepKernel } from '../step-kernel';
import { RunSettings } from '../../history/accounts/run-settings';
import { mkdirSync, writeFileSync } from 'fs';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { SwarmloopConfigModule } from '../../config/config.module';
import { writeEnvOverrides } from '../../testing/env.spec-helpers';
import { AppConfig } from '../../config/env/env';
import { StepEventLog } from '../../history/documents/step-event.log';
import { Clock } from '../../core/clock';
import { runGit } from '../../git/repo.spec-helpers';
import { DocumentRepository } from '../../history/documents/document.repository';
import { FlowRepository } from '../../history/documents/flow.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { VisitRepository } from '../../history/visits/visit.repository';
import { PipelineModule } from '../../pipeline/pipeline.module';
import { seedMigratedDatabase } from '../../testing/migrated-database.spec-helpers';
import { expectGolden, recordingDocuments, traceRun } from '../../testing/step-trace.spec-helpers';
import { BranchCheckout } from '../shared/git-work/branch-checkout';
import { CheckoutService } from '../shared/git-work/checkout.service';
import { RunNames } from '../shared/reports/run-names';
import { RunAuthor } from '../shared/reports/run-author';
import { GitRefusal } from '../shared/git-work/git-refusal';
import { RebasedPublisher } from '../shared/publishing/rebased-publisher';
import { BranchStep } from './branch.step';
import { storeRun } from '../../testing/store-run.spec-helpers';

const KEY = 'PROJ-30';
const BRANCH = `feature/${KEY}-ship-the-field`;

describe('branch step golden traces', () => {
  let root: string;
  let app: Awaited<ReturnType<typeof boot>>;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'swarmloop-branch-golden-'));
    app = await boot(root);
  });

  afterEach(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });

  async function trace(name: string, trees: Record<string, string>, stub?: () => void) {
    await seed(app, trees);
    stub?.();
    const documents = recordingDocuments(app.get(DocumentRepository));
    const kernel = new StepKernel(
      app.get(RunRepository),
      documents,
      app.get(VisitRepository),
      app.get(FlowRepository),
      app.get(Clock),
      app.get(AppConfig),
      app.get(StepEventLog),
      app.get(RunSettings),
    );
    const names = app.get(RunNames);
    const step = new BranchStep(
      kernel,
      new BranchCheckout(kernel, names, app.get(CheckoutService)),
      names,
      app.get(RebasedPublisher),
      app.get(GitRefusal),
      app.get(RunAuthor),
    );
    const result = await step.execute(KEY);
    const git = Object.fromEntries(
      Object.entries(trees).map(([repo, tree]) => [
        repo,
        {
          branch: runGit(tree, ['branch', '--show-current']).trim(),
          refs: runGit(tree, ['for-each-ref', '--format=%(refname) %(objectname)']).trim().split('\n'),
          log: runGit(tree, ['log', '--format=%s']).trim().split('\n'),
        },
      ]),
    );
    expectGolden(`branch.${name}`, {
      result: { exitCode: result.exitCode, message: result.message },
      ...(await traceRun(app.get(DataSource), KEY, { branch: documents.kinds })),
      git,
    });
  }

  it('creates the feature branch', async () => {
    await trace('ok', { demo: worktree(root, 'demo') });
  });

  it('keeps the commits of an earlier branch under refs/swarmloop/earlier', async () => {
    const tree = worktree(root, 'demo');
    runGit(tree, ['switch', '-c', BRANCH]);
    writeFileSync(join(tree, 'WORK'), 'WORK\n');
    runGit(tree, ['add', 'WORK']);
    runGit(tree, ['commit', '-q', '-m', 'WORK']);
    runGit(tree, ['switch', '--detach', 'origin/main']);
    await trace('earlier-branch-kept', { demo: tree });
  });

  it('fails with a SwarmloopError when a repo has no worktree', async () => {
    await trace('swarmloop-error', {});
  });

  it('fails with the generic text when a dependency throws a plain Error', async () => {
    const tree = worktree(root, 'demo');
    await trace('plain-error', { demo: tree }, () => {
      jest.spyOn(app.get(DocumentRepository), 'latestBodiesOf').mockRejectedValueOnce(new Error('disk gone'));
    });
  });
});

async function boot(root: string) {
  await writeEnvOverrides(root, envOverrides(root));
  await seedMigratedDatabase(root);
  return Test.createTestingModule({
    imports: [SwarmloopConfigModule.forRoot(join(root, '.env')), PipelineModule],
  }).compile();
}

async function seed(app: Awaited<ReturnType<typeof boot>>, trees: Record<string, string>): Promise<void> {
  const seeded = await app.get(RunRepository).begin(KEY, 'branch');
  seeded.status = 'waiting';
  seeded.currentStep = 'branch';
  await storeRun(app.get(RunRepository), seeded);
  const documents = app.get(DocumentRepository);
  await documents.putDocument(
    seeded,
    'requirements',
    `${JSON.stringify({ prompt: 'Ship the field\n', tickets: [{ key: KEY, summary: 'Ship the field' }] })}\n`,
  );
  await documents.putDocument(
    seeded,
    'repos',
    Object.keys(trees).length ? `${Object.keys(trees).join('\n')}\n` : 'missing\n',
  );
}

/** A clone with a bare origin and a detached worktree for the run, as the prepare step leaves it. */
function worktree(root: string, name: string): string {
  const clone = join(root, name);
  const remote = join(root, `${name}.git`);
  const tree = join(root, 'worktrees', KEY, name);
  runGit(root, ['init', '-q', '-b', 'main', clone]);
  writeFileSync(join(clone, 'README'), `${name}\n`);
  runGit(clone, ['add', 'README']);
  runGit(clone, ['commit', '-q', '-m', name]);
  runGit(root, ['init', '-q', '--bare', remote]);
  runGit(clone, ['remote', 'add', 'origin', remote]);
  runGit(clone, ['push', '-q', '-u', 'origin', 'main']);
  mkdirSync(join(tree, '..'), { recursive: true });
  runGit(clone, ['worktree', 'add', '-q', '--detach', tree, 'origin/main']);
  return tree;
}

function envOverrides(root: string): Record<string, string> {
  return {
    REQUIREMENTS_VIA: 'direct',
    GITLAB_BASE_URL: '',
    GITHUB_BASE_URL: '',
    MAX_RETURNS: '3',
    MAX_RUN_USD: '25',
    AGENTS_PLAN: 'cursor:opus-5.5-extra-high',
    AGENTS_IMPLEMENT: 'cursor:grok-4.7',
    AGENTS_REVIEW: 'cursor:opus-5.5-extra-high',
    SWARMLOOP_ROOT: root,
  };
}
