import 'reflect-metadata';

import { getRepositoryToken } from '@nestjs/typeorm';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { Repository } from 'typeorm';

import { CheckoutRepository } from '../../history/accounts/checkout.repository';
import { CiJobEntity } from '../../history/checks-figures/ci-job.entity';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunRepository } from '../../history/runs/run.repository';
import type { PipelineSnapshot } from '../../integrations/code-host/code-host';
import { PipelineService } from '../../pipeline/pipeline.service';
import { featureWorktree, git } from '../../testing/runs.spec-helpers';
import { boot, job, seed, shot, stampSettled, workflowCheck } from './pipeline.step.spec-helpers';

const KEY = 'PROJ-340';

type App = Awaited<ReturnType<typeof boot>>;

/** A run of `group/demo` whose repository folder is `demo`, with its worktree on the commit that CI read. */
async function seeded(app: App, root: string): Promise<void> {
  const { tree } = featureWorktree(root, KEY);
  git(tree, ['remote', 'set-url', 'origin', 'https://gitlab.example/group/demo.git']);
  const sha = git(tree, ['rev-parse', 'HEAD']).trim();
  await seed(app, KEY, `project: group/demo\nref: feature/${KEY}\nsha: ${sha}\n`);
  const run = (await app.get(RunRepository).findRun(KEY))!;
  await app.get(DocumentRepository).putDocument(run, 'repos', 'demo\n');
  await app.get(CheckoutRepository).saveCheckout('demo', '', 'https://gitlab.example/group/demo.git');
  await stampSettled(app, KEY, ['demo']);
}

function rows(app: App): Promise<CiJobEntity[]> {
  return app.get<Repository<CiJobEntity>>(getRepositoryToken(CiJobEntity)).find({ order: { jobId: 'ASC' } });
}

async function stepOf(snapshot: PipelineSnapshot, rerun = false) {
  const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-ci-jobs-'));
  const read = jest.fn(() => Promise.resolve({ snapshot }));
  const infra = rerun ? { rerunFailedJobs: jest.fn(() => Promise.resolve({ attempt: 2 })) } : {};
  const app = await boot(
    root,
    read,
    jest.fn(() => Promise.resolve({ trace: 'log\n' })),
    undefined,
    undefined,
    undefined,
    infra,
  );
  await seeded(app, root);
  return app;
}

describe('pipeline step keeps the jobs of a finished CI', () => {
  afterEach(() => jest.restoreAllMocks());

  it('leaves one row for each job of a green CI', async () => {
    const app = await stepOf(shot('success', [job(5, 'unit', false, 'success')], [workflowCheck({ id: 5, jobId: 5 })]));
    try {
      const result = await app.get(PipelineService).step('pipeline', KEY);
      expect(result.exitCode).toBe(0);
      expect((await app.get(RunRepository).findRun(KEY))?.status).toBe('done');
      expect(await rows(app)).toMatchObject([
        {
          repository: 'demo',
          project: 'group/demo',
          pipelineId: 9,
          jobId: 5,
          name: 'unit',
          result: 'success',
          durationMs: 90000,
          queuedMs: 4000,
          startedAt: '2026-12-20T09:00:04.000Z',
          endedAt: '2026-12-20T09:01:34.000Z',
          steps: null,
        },
      ]);
    } finally {
      await app.close();
    }
  });

  it('leaves one row for each job of a red CI, the failed one and the green one, and still returns the run', async () => {
    const snapshot = shot(
      'failed',
      [job(7, 'unit', false)],
      [workflowCheck({ id: 7, jobId: 7, status: 'failed' }), workflowCheck({ id: 8, jobId: 8, name: 'lint' })],
    );
    const app = await stepOf(snapshot, true);
    try {
      const result = await app.get(PipelineService).step('pipeline', KEY);
      expect(result.exitCode).toBe(0);
      expect((await app.get(RunRepository).findRun(KEY))?.currentStep).toBe('implement');
      const stored = await rows(app);
      expect(stored.map((row) => [row.jobId, row.name, row.result])).toEqual([
        [7, 'unit', 'failed'],
        [8, 'lint', 'success'],
      ]);
    } finally {
      await app.close();
    }
  });
});
