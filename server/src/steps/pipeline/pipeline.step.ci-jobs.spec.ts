import 'reflect-metadata';

import { getRepositoryToken } from '@nestjs/typeorm';
import { mkdirSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { Repository } from 'typeorm';

import { CheckoutRepository } from '../../history/accounts/checkout.repository';
import { ChecksReportInputs } from '../../history/checks-figures/report-inputs';
import { CiJobEntity } from '../../history/checks-figures/ci-job.entity';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunRepository } from '../../history/runs/run.repository';
import type { PipelineSnapshot } from '../../integrations/code-host/code-host';
import { checksReport } from '../../pipeline/backlog/checks-report/report-figures';
import { PipelineService } from '../../pipeline/pipeline.service';
import { featureWorktree, git } from '../../testing/runs.spec-helpers';
import { boot, job, seed, shot, stampSettled, workflowCheck } from './pipeline.step.spec-helpers';

const KEY = 'PROJ-340';

type App = Awaited<ReturnType<typeof boot>>;

/** The worktree of another run beside the first one's, in the clone `featureWorktree` made. */
function nextWorktree(root: string, key: string): string {
  const tree = join(root, 'worktrees', key, 'demo');
  mkdirSync(join(tree, '..'), { recursive: true });
  git(join(root, 'demo'), ['worktree', 'add', '-b', `feature/${key}-ship-the-field`, tree, 'main']);
  return tree;
}

/** A run of `group/demo` whose repository folder is `demo`, with its worktree on the commit that CI read. */
async function seeded(app: App, root: string, key = KEY, first = true): Promise<void> {
  const tree = first ? featureWorktree(root, key).tree : nextWorktree(root, key);
  git(tree, ['remote', 'set-url', 'origin', 'https://gitlab.example/group/demo.git']);
  const sha = git(tree, ['rev-parse', 'HEAD']).trim();
  await seed(app, key, `project: group/demo\nref: feature/${key}\nsha: ${sha}\n`);
  const run = (await app.get(RunRepository).findRun(key))!;
  await app.get(DocumentRepository).putDocument(run, 'repos', 'demo\n');
  await app.get(CheckoutRepository).saveCheckout('demo', '', 'https://gitlab.example/group/demo.git');
  await stampSettled(app, key, ['demo']);
}

function rows(app: App): Promise<CiJobEntity[]> {
  return app.get<Repository<CiJobEntity>>(getRepositoryToken(CiJobEntity)).find({ order: { jobId: 'ASC' } });
}

/** The pipeline step on a run whose CI reads `snapshotOf(asked)`: `asked` is true once the host was asked to run the failed jobs again. */
async function stepOf(snapshotOf: (asked: boolean, ref: string) => PipelineSnapshot, trace = 'log\n') {
  const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-ci-jobs-'));
  let asked = false;
  const read = jest.fn((ref: { ref: string }) => Promise.resolve({ snapshot: snapshotOf(asked, ref.ref) }));
  const rerunFailedJobs = jest.fn(() => {
    asked = true;
    return Promise.resolve({ attempt: 2 });
  });
  const readTrace = jest.fn(() => (trace ? Promise.resolve({ trace }) : Promise.reject(new Error('the log is gone'))));
  const app = await boot(root, read, readTrace, undefined, undefined, undefined, { rerunFailedJobs });
  await seeded(app, root);
  return { app, root, again: () => (asked = false) };
}

describe('pipeline step keeps the jobs of a finished CI', () => {
  afterEach(() => jest.restoreAllMocks());

  it('leaves one row for each job of a green CI', async () => {
    const { app } = await stepOf(() =>
      shot('success', [job(5, 'unit', false, 'success')], [workflowCheck({ id: 5, jobId: 5 })]),
    );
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
    const { app } = await stepOf(() =>
      shot(
        'failed',
        [job(7, 'unit', false)],
        [workflowCheck({ id: 7, jobId: 7, status: 'failed' }), workflowCheck({ id: 8, jobId: 8, name: 'lint' })],
      ),
    );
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

  it('keeps the failed jobs of the CI before the re-run, whose own read shows only the newest jobs', async () => {
    const { app } = await stepOf((asked) =>
      asked
        ? shot('success', [job(17, 'unit', false, 'success')], [workflowCheck({ id: 17, jobId: 17 })])
        : shot('failed', [job(7, 'unit', false)], [workflowCheck({ id: 7, jobId: 7, status: 'failed' })]),
    );
    try {
      await app.get(PipelineService).step('pipeline', KEY);
      expect((await rows(app)).map((row) => [row.jobId, row.result])).toEqual([
        [7, 'failed'],
        [17, 'success'],
      ]);
    } finally {
      await app.close();
    }
  });

  it('keeps the jobs of a red CI whose log cannot be read, which stops the run before it returns', async () => {
    const { app } = await stepOf(
      () => shot('failed', [job(7, 'unit', false)], [workflowCheck({ id: 7, jobId: 7, status: 'failed' })]),
      '',
    );
    try {
      await app.get(PipelineService).step('pipeline', KEY);
      expect((await rows(app)).map((row) => [row.jobId, row.result])).toEqual([[7, 'failed']]);
    } finally {
      await app.close();
    }
  });
});

/** A GitHub-shaped CI with one workflow: its job is `test`, listed as `test` by the run and checked as `ci / test`. */
function githubShot(id: number, status: 'failed' | 'success'): PipelineSnapshot {
  const failed = status === 'failed';
  const steps = [
    { name: 'Set up job', ms: 1000, setUp: true, result: 'success' },
    { name: 'Run npm test', ms: 50000, setUp: false, result: failed ? 'failure' : 'success' },
  ];
  const check = workflowCheck({ id, jobId: id, name: 'ci / test', jobName: 'test', status, steps });
  return shot(status, [job(id, 'test', false, status)], [check]);
}

describe('the checks report of runs the pipeline step read', () => {
  afterEach(() => jest.restoreAllMocks());

  it('shows a job of one workflow with its return, its failed step and its pass on a re-run', async () => {
    const passing = 'PROJ-341';
    const { app, root, again } = await stepOf((asked, ref) =>
      githubShot(asked ? 17 : 7, ref.includes(passing) && asked ? 'success' : 'failed'),
    );
    try {
      await app.get(PipelineService).step('pipeline', KEY);
      expect((await app.get(RunRepository).findRun(KEY))?.currentStep).toBe('implement');
      again();
      await seeded(app, root, passing, false);
      await app.get(PipelineService).step('pipeline', passing);
      expect((await app.get(RunRepository).findRun(passing))?.status).toBe('done');

      const finished = await Promise.all(
        [KEY, passing].map(async (key) => {
          const { id } = (await app.get(RunRepository).findRun(key))!;
          return { id, key, doneAt: '', checksMs: 0, ciMs: 0 };
        }),
      );
      const report = checksReport(
        {
          repository: 'demo',
          runs: finished,
          rows: await app.get(ChecksReportInputs).rowsOf(finished, 'demo'),
          recorded: [],
        },
        null,
        null,
      );

      expect(report.jobs).toMatchObject([
        { name: 'test', returns: 1, failedSteps: ['Run npm test'], rerunPasses: 1, waitMs: 4000 * 4 },
      ]);
    } finally {
      await app.close();
    }
  });
});
