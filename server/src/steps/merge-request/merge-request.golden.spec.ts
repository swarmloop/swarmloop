import 'reflect-metadata';
import { RunStop } from '../../agent/run/stop';
import { RunSettings } from '../../history/accounts/run-settings';
import { StepKernel } from '../step-kernel';
import { mkdirSync, writeFileSync } from 'fs';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { SwarmloopConfigModule } from '../../config/config.module';
import { writeEnvOverrides } from '../../testing/env.spec-helpers';
import { seedMigratedDatabase } from '../../testing/migrated-database.spec-helpers';
import { AppConfig } from '../../config/env/env';
import { StepEventLog } from '../../history/documents/step-event.log';
import { Clock } from '../../core/clock';
import { runGit } from '../../git/repo.spec-helpers';
import { CheckoutRepository } from '../../history/accounts/checkout.repository';
import { storeOrigins } from '../../testing/stored-origins.spec-helpers';
import { DocumentRepository } from '../../history/documents/document.repository';
import { FlowRepository } from '../../history/documents/flow.repository';
import { markReadOnly, stampStored } from '../shared/visits/gate.spec-helpers';
import { RepositoryAccess } from '../shared/git-work/repository-access';
import { RunRepository } from '../../history/runs/run.repository';
import { VisitRepository } from '../../history/visits/visit.repository';
import { CodeHostRegistry } from '../../integrations/code-host/code-host.registry';
import { RunHosts } from '../../integrations/code-host/run-hosts';
import { PipelineModule } from '../../pipeline/pipeline.module';
import { expectGolden, recordingDocuments, traceRun } from '../../testing/step-trace.spec-helpers';
import { RunReport } from '../shared/reports/run-report';
import { GitRefusal } from '../shared/git-work/git-refusal';
import { RunNames } from '../shared/reports/run-names';
import { StaleReview } from '../shared/review-rounds/stale-review';
import { MergeRequestTemplate } from './template';
import { MergeRequestStep } from './merge-request.step';
import { storeRun } from '../../testing/store-run.spec-helpers';

const KEY = 'PROJ-200';
const MR_URL = 'https://gitlab.example/group/demo/-/merge_requests/12';

const NOTES = { requirements: 'a', code: 'b', behavior: 'c' };
const PARTS = { line: 'Ships the field.', done: ['x'], worthALook: [], notes: NOTES, risk: 'low', riskReason: 'small' };

describe('merge-request step golden traces', () => {
  let root: string;
  let app: Awaited<ReturnType<typeof boot>>;
  let host: Record<'findMergeRequest' | 'openMergeRequest' | 'updateMergeRequest', jest.Mock>;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'swarmloop-mr-golden-'));
    app = await boot(root);
    host = { findMergeRequest: jest.fn(), openMergeRequest: jest.fn(), updateMergeRequest: jest.fn() };
    jest.spyOn(RunHosts.prototype, 'byName').mockReturnValue(host as never);
    host.findMergeRequest.mockResolvedValue({ record: null });
    host.openMergeRequest.mockResolvedValue({
      record: { project: 'group/demo', iid: 12, url: MR_URL, summary: '', draft: true },
      draftsUnavailable: false,
    });
    host.updateMergeRequest.mockResolvedValue(undefined);
  });

  afterEach(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });

  async function trace(name: string, options: { implementation?: boolean; ahead?: boolean; report?: boolean } = {}) {
    const tree = featureTree(root, options.ahead === true);
    await storeOrigins(app, root);
    await seed(app, options.implementation !== false, options.report === true);
    const documents = recordingDocuments(app.get(DocumentRepository));
    const step = stepFor(app, documents);
    const result = await step.execute(KEY);
    expectGolden(`merge-request.${name}`, {
      result: { exitCode: result.exitCode, message: result.message },
      ...(await traceRun(app.get(DataSource), KEY, { 'merge-request': documents.kinds })),
      hostCalls: {
        find: host.findMergeRequest.mock.calls,
        open: host.openMergeRequest.mock.calls,
        update: host.updateMergeRequest.mock.calls,
      },
      git: {
        demo: {
          branch: runGit(tree, ['branch', '--show-current']).trim(),
          refs: runGit(tree, ['for-each-ref', '--format=%(refname) %(objectname)']).trim().split('\n'),
          log: runGit(tree, ['log', '--format=%s']).trim().split('\n'),
        },
      },
    });
  }

  it('creates the merge request', async () => {
    await trace('created', { ahead: true, report: true });
  });

  it('opens the merge request when a read-only repository changed after the review', async () => {
    featureTree(root, true);
    await storeOrigins(app, root);
    await seed(app, true, false);
    const documents = app.get(DocumentRepository);
    const run = (await app.get(RunRepository).findRun(KEY))!;
    const legacy = join(root, 'worktrees', KEY, 'legacy');
    mkdirSync(legacy, { recursive: true });
    runGit(legacy, ['init', '-q', '-b', 'main']);
    writeFileSync(join(legacy, 'notes.txt'), 'legacy\n');
    runGit(legacy, ['add', '.']);
    runGit(legacy, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'legacy']);
    await documents.putDocument(run, 'repos', 'demo\nlegacy\n');
    await documents.putDocument(run, 'delivery', 'demo published\nlegacy read\n');
    await markReadOnly(app, KEY, ['legacy']);
    writeFileSync(join(legacy, 'notes.txt'), 'edited\n');

    await stepFor(app, documents).execute(KEY);

    expect(host.openMergeRequest).toHaveBeenCalledTimes(1);
  });

  it('keeps the stored report text as the body for a legacy result', async () => {
    await trace('legacy-report', { ahead: true });
  });

  it('reuses an existing merge request and updates its description', async () => {
    host.findMergeRequest.mockResolvedValue({
      record: {
        project: 'group/demo',
        iid: 9,
        url: 'https://gitlab.example/group/demo/-/merge_requests/9',
        summary: 'Already open.',
        draft: true,
      },
    });
    await trace('reused', { report: true });
  });

  it('fails with a SwarmloopError when the implementation is missing', async () => {
    await trace('swarmloop-error', { implementation: false });
  });

  it('fails with the generic text when the host client throws a plain Error', async () => {
    host.findMergeRequest.mockRejectedValue(new Error('socket hang up'));
    await trace('plain-error');
  });
});

async function boot(root: string) {
  await writeEnvOverrides(root, envOverrides(root));
  await seedMigratedDatabase(root);
  return Test.createTestingModule({
    imports: [SwarmloopConfigModule.forRoot(join(root, '.env')), PipelineModule],
  }).compile();
}

/** The merge request step of the app, writing its documents through `documents`. */
function stepFor(app: Awaited<ReturnType<typeof boot>>, documents: DocumentRepository): MergeRequestStep {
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
  return new MergeRequestStep(
    kernel,
    app.get(CodeHostRegistry),
    new RunStop(),
    app.get(RunReport),
    app.get(StaleReview),
    app.get(RunNames),
    app.get(MergeRequestTemplate),
    app.get(GitRefusal),
    app.get(CheckoutRepository),
    app.get(RepositoryAccess),
  );
}

async function seed(app: Awaited<ReturnType<typeof boot>>, implementation: boolean, report: boolean): Promise<void> {
  const runs = app.get(RunRepository);
  const documents = app.get(DocumentRepository);
  const seeded = await runs.begin(KEY, 'merge-request');
  seeded.status = 'waiting';
  seeded.currentStep = 'commit';
  seeded.codeHost = 'gitlab';
  await storeRun(runs, seeded);
  await documents.putDocument(
    seeded,
    'requirements',
    `${JSON.stringify({ prompt: 'Ship the field\n', tickets: [{ key: KEY, summary: 'Ship the field' }] })}\n`,
  );
  await documents.putDocument(seeded, 'repos', 'demo\n');
  if (implementation) {
    await documents.putDocument(seeded, 'implementation', 'changed the field\n');
    await documents.putDocument(seeded, 'review_report', 'Ships the field.\n');
    if (report) {
      await documents.putDocument(seeded, 'review_report_result', `${JSON.stringify(PARTS)}\n`);
    }
    await stampStored(app, seeded, 'review_report', ['demo']);
  }
}

/** A pushed feature branch whose origin url points at the gitlab host, with one commit ahead of main when `ahead`. */
function featureTree(root: string, ahead: boolean): string {
  const clone = join(root, 'demo');
  const remote = join(root, 'demo.git');
  const tree = join(root, 'worktrees', KEY, 'demo');
  const branch = `feature/${KEY}-ship-the-field`;
  runGit(root, ['init', '-q', '-b', 'main', clone]);
  mkdirSync(join(clone, 'src'), { recursive: true });
  writeFileSync(join(clone, 'src', 'readme.ts'), 'export const readme = 1;\n');
  runGit(clone, ['add', 'src/readme.ts']);
  runGit(clone, ['commit', '-q', '-m', 'init']);
  runGit(root, ['init', '-q', '--bare', remote]);
  runGit(clone, ['remote', 'add', 'origin', remote]);
  runGit(clone, ['push', '-q', '-u', 'origin', 'main']);
  runGit(clone, ['remote', 'set-head', 'origin', 'main']);
  runGit(clone, ['switch', '-q', '-c', 'holder']);
  mkdirSync(join(tree, '..'), { recursive: true });
  runGit(clone, ['worktree', 'add', '-q', '-b', branch, tree, 'main']);
  if (ahead) {
    writeFileSync(join(tree, 'src', 'feature.ts'), 'export const feature = 1;\n');
    runGit(tree, ['add', 'src/feature.ts']);
    runGit(tree, ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', 'commit', '-q', '-m', 'Ship the field']);
  }
  runGit(tree, ['push', '-q', '-u', 'origin', branch]);
  runGit(tree, ['remote', 'set-url', 'origin', 'git@gitlab.example:group/demo.git']);
  return tree;
}

function envOverrides(root: string): Record<string, string> {
  return {
    REQUIREMENTS_VIA: 'direct',
    GITLAB_BASE_URL: 'https://gitlab.example',
    GITLAB_TOKEN: 'golden-token',
    GITHUB_BASE_URL: '',
    MAX_RETURNS: '3',
    MAX_RUN_USD: '25',
    AGENTS_PLAN: 'cursor:opus-5.5-extra-high',
    AGENTS_IMPLEMENT: 'cursor:grok-4.7',
    AGENTS_REVIEW: 'cursor:opus-5.5-extra-high',
    SWARMLOOP_ROOT: root,
  };
}
