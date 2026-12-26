import 'reflect-metadata';

import { writeFileSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { DocumentRepository } from '../../history/documents/document.repository';
import { FlakyTestRepository } from '../../history/stats/flaky-test.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { seedBacklogTask } from '../shared/questions/question-holds.spec-helpers';
import { PipelineService } from '../../pipeline/pipeline.service';
import { renderMergeRequest } from '../merge-request/record';
import type { PipelineCheck } from '../../integrations/code-host/code-host';
import {
  boot,
  commitAll,
  fakeWait,
  gitRepo,
  job,
  one,
  seed,
  shot,
  stampSettled,
  workflowCheck,
} from './pipeline.step.spec-helpers';
import { FlakyTestEntity } from '../../history/stats/flaky-test.entity';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';

const KEY = 'PROJ-330';
const SHA_A = 'a'.repeat(40);
const FAILED_LOG =
  'result: fail\nproject: group/demo\npipeline: 8\njob: unit\nstage: test\n\nunit.test.ts seed 20260101 failed\n';

type App = Awaited<ReturnType<typeof boot>>;

/** A run whose pipeline failed once on `sha`, with a merge request that has a summary. */
async function failedOnce(app: App, sha = SHA_A): Promise<void> {
  await seed(app, KEY, `${one}sha: ${sha}\n`);
  const run = (await app.get(RunRepository).findRun(KEY))!;
  const documents = app.get(DocumentRepository);
  await documents.putDocument(run, 'pipeline_log', FAILED_LOG);
  await documents.putDocument(
    run,
    'merge_request',
    renderMergeRequest([
      {
        project: 'group/demo',
        iid: 1,
        url: 'https://gitlab.example/group/demo/-/merge_requests/1',
        draft: false,
        summary: 'Ships the field.',
      },
    ]),
  );
}

/**
 * A snapshot in the shape the adapters give: a failed job is in `jobs` and in `checks`, every other job (a passed one
 * too) only in `checks`, as `[job id, name, status]`.
 */
function ciShot(status: string, entries: [number, string, PipelineCheck['status']][]) {
  const failed = entries.filter(([, , state]) => state === 'failed');
  const checks = entries.map(([id, name, state]) => workflowCheck({ id, jobId: id, name, status: state }));
  return shot(
    status,
    failed.map(([id, name]) => job(id, name, false)),
    checks,
  );
}

async function bootPassing(root: string, trace = jest.fn()) {
  const updateMergeRequest = jest.fn(() => Promise.resolve());
  const read = jest.fn(() => Promise.resolve({ snapshot: ciShot('success', [[5, 'unit', 'success']]) }));
  const setDraft = jest.fn(() => Promise.resolve());
  const app = await boot(root, read, trace, undefined, undefined, undefined, { updateMergeRequest, setDraft });
  return { app, read, updateMergeRequest };
}

function records(app: App): Promise<FlakyTestEntity[]> {
  return app.get<Repository<FlakyTestEntity>>(getRepositoryToken(FlakyTestEntity)).find();
}

const earlier = {
  runId: 'PROJ-1',
  project: 'group/demo',
  repository: 'demo',
  test: 'unit',
  ref: 'feature/other',
  seed: '',
  failedLog: 'x',
  passedLog: 'y',
  createdAt: '2026-01-01T00:00:00.000Z',
};

describe('pipeline step and flaky tests', () => {
  afterEach(() => jest.restoreAllMocks());

  it('stores a job that failed and passed on the same sha, shows it and goes on', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-flaky-'));
    const trace = jest.fn(() => Promise.resolve({ trace: 'passed log\n' }));
    const { app, updateMergeRequest } = await bootPassing(root, trace);
    try {
      await failedOnce(app);
      const result = await app.get(PipelineService).step('pipeline', KEY);
      expect(result.exitCode).toBe(0);
      expect(await records(app)).toMatchObject([
        {
          runId: KEY,
          project: 'group/demo',
          test: 'unit',
          ref: 'feature/PROJ-300-ship',
          seed: '20260101',
          passedLog: 'passed log\n',
        },
      ]);
      expect(await app.get(DocumentRepository).latestBody(KEY, 'flaky')).toBe('flaky: unit');
      expect(updateMergeRequest).toHaveBeenCalledWith('group/demo', 1, 'Ships the field.\n\nflaky: unit');
      expect(await app.get(DocumentRepository).latestBody(KEY, 'merge_request')).toContain('flaky: unit');
    } finally {
      await app.close();
    }
  });

  it('makes no record for a pass after the rebase onto the default branch', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-flaky-rebase-'));
    const trace = jest.fn(() => Promise.resolve({ trace: 'passed log\n' }));
    const { app } = await bootPassing(root, trace);
    try {
      await failedOnce(app);
      const run = (await app.get(RunRepository).findRun(KEY))!;
      const rebaseLog =
        'result: rebase\nproject: group/demo\ndefault branch: origin/main\ntest only on it: unit.test.ts\n';
      await app.get(DocumentRepository).putDocument(run, 'pipeline_log', rebaseLog);
      const result = await app.get(PipelineService).step('pipeline', KEY);
      expect(result.exitCode).toBe(0);
      expect(await records(app)).toHaveLength(0);
      expect(await app.get(DocumentRepository).latestBody(KEY, 'flaky')).toBeNull();
    } finally {
      await app.close();
    }
  });

  it('records a test with a record on another run and on main, goes on and sends no backlog event', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-flaky-block-'));
    const { app } = await bootPassing(
      root,
      jest.fn(() => Promise.resolve({ trace: 'ok\n' })),
    );
    try {
      await failedOnce(app);
      const backlogId = await seedBacklogTask(app, KEY);
      await app.get(FlakyTestRepository).record({ ...earlier });
      await app.get(FlakyTestRepository).record({ ...earlier, runId: 'PROJ-2', ref: 'main' });
      const result = await app.get(PipelineService).step('pipeline', KEY);
      expect(result.exitCode).toBe(0);
      expect(result.message).not.toContain('TEST_FLAKY');
      expect(await records(app)).toHaveLength(3);
      expect(await app.get(BacklogRepository).events(backlogId, 10)).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('records a later commit that touches only the failing test file and keeps the earlier record', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-flaky-commit-'));
    const { app } = await bootPassing(
      root,
      jest.fn(() => Promise.resolve({ trace: 'ok\n' })),
    );
    try {
      const cwd = join(root, 'worktrees', KEY, 'demo');
      await gitRepo(app, cwd, 'https://gitlab.example/group/demo.git');
      writeFileSync(join(cwd, 'unit.test.ts'), 'expect(1).toBe(1);\n');
      writeFileSync(join(cwd, 'code.ts'), 'export const a = 1;\n');
      const failedSha = commitAll(cwd, 'base');
      writeFileSync(join(cwd, 'unit.test.ts'), 'expect(1).toBeGreaterThan(0);\n');
      const passedSha = commitAll(cwd, 'loosen the assertion');
      await failedOnce(app, failedSha);
      const run = (await app.get(RunRepository).findRun(KEY))!;
      const documents = app.get(DocumentRepository);
      await documents.putDocument(run, 'repos', 'demo\n');
      await documents.putDocument(run, 'pipeline_ref', `${one}sha: ${passedSha}\n`);
      await app.get(FlakyTestRepository).record({ ...earlier });
      await stampSettled(app, KEY, ['demo']);
      await app.get(PipelineService).step('pipeline', KEY);
      const stored = await records(app);
      expect(stored.map((record) => record.runId)).toEqual(['PROJ-1', KEY]);
      expect(stored[1]?.repository).toBe('demo');
      expect(await documents.latestBody(KEY, 'flaky')).toBe('flaky: unit');
    } finally {
      await app.close();
    }
  });

  it('does not replace a merge request description it has no stored text for', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-flaky-empty-'));
    const { app, updateMergeRequest } = await bootPassing(
      root,
      jest.fn(() => Promise.resolve({ trace: 'ok\n' })),
    );
    try {
      await failedOnce(app);
      const run = (await app.get(RunRepository).findRun(KEY))!;
      const url = 'https://gitlab.example/group/demo/-/merge_requests/1';
      await app
        .get(DocumentRepository)
        .putDocument(
          run,
          'merge_request',
          renderMergeRequest([{ project: 'group/demo', iid: 1, url, draft: false, summary: '' }]),
        );
      await app.get(PipelineService).step('pipeline', KEY);
      expect(await records(app)).toHaveLength(1);
      expect(updateMergeRequest).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('stores nothing and makes no extra host call for a pass with no earlier failure', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-flaky-none-'));
    const trace = jest.fn();
    const { app, updateMergeRequest } = await bootPassing(root, trace);
    try {
      await seed(app, KEY, `${one}sha: ${SHA_A}\n`);
      const result = await app.get(PipelineService).step('pipeline', KEY);
      expect(result.exitCode).toBe(0);
      expect(await records(app)).toEqual([]);
      expect(await app.get(DocumentRepository).latestBody(KEY, 'flaky')).toBeNull();
      expect(trace).not.toHaveBeenCalled();
      expect(updateMergeRequest).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  describe('a failed CI job that runs once more', () => {
    const matrixFailed = ciShot('failed', [
      [5, 'unit (1)', 'failed'],
      [6, 'unit (2)', 'success'],
    ]);
    const matrixPassed = ciShot('success', [
      [5, 'unit (1)', 'success'],
      [6, 'unit (2)', 'success'],
    ]);
    const wholeFailed = ciShot('failed', [
      [5, 'unit (1)', 'failed'],
      [6, 'unit (2)', 'failed'],
    ]);
    const trace = () => jest.fn(() => Promise.resolve({ trace: 'unit.test.ts seed 20260101 failed\n' }));
    /** The failed log of `unit (1)` in pipeline 9: the one a return to implement leaves for the commit. */
    const FAILED_UNIT_1_OF_9 = 'result: fail\nproject: group/demo\npipeline: 9\njob: unit (1)\nstage: test\n';

    it('records a re-run that passes as a flaky check, sends nothing to the backlog and goes on', async () => {
      const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-rerun-pass-'));
      const read = jest
        .fn()
        .mockResolvedValueOnce({ snapshot: matrixFailed })
        .mockResolvedValue({ snapshot: matrixPassed });
      const rerunFailedJobs = jest.fn(() => Promise.resolve({ attempt: 2 }));
      const app = await boot(root, read, trace(), undefined, undefined, undefined, { rerunFailedJobs });
      try {
        await seed(app, KEY, `${one}sha: ${SHA_A}\n`);
        const backlogId = await seedBacklogTask(app, KEY);
        const cwd = join(root, 'worktrees', KEY, 'demo');
        await gitRepo(app, cwd, 'https://gitlab.example/group/demo.git');
        writeFileSync(join(cwd, 'code.ts'), 'export const a = 1;\n');
        commitAll(cwd, 'base');
        const run = (await app.get(RunRepository).findRun(KEY))!;
        await app.get(DocumentRepository).putDocument(run, 'repos', 'demo\n');
        await stampSettled(app, KEY, ['demo']);
        const result = await app.get(PipelineService).step('pipeline', KEY, { auto: true });
        expect(result.exitCode).toBe(0);
        expect(rerunFailedJobs).toHaveBeenCalledWith('group/demo', 9);
        expect(await records(app)).toMatchObject([
          {
            runId: KEY,
            project: 'group/demo',
            repository: 'demo',
            test: 'unit (1)',
            failedLog: expect.stringContaining('unit (1)'),
            passedLog: 'unit.test.ts seed 20260101 failed\n',
          },
        ]);
        expect(await app.get(DocumentRepository).latestBody(KEY, 'flaky')).toBe('flaky: unit (1)');
        expect(await app.get(BacklogRepository).events(backlogId, 10)).toEqual([]);
      } finally {
        await app.close();
      }
    });

    it('waits for the started attempt when the host still shows the failed run after the re-run request, then records the flaky pass', async () => {
      const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-rerun-lag-'));
      const atAttempt = (snapshot: typeof matrixFailed, attempt: number) => ({
        ...snapshot,
        runs: snapshot.runs.map((run) => ({ ...run, attempt })),
      });
      let requested = false;
      let lagged = false;
      const read = jest.fn(() => {
        if (!requested || !lagged) {
          lagged = requested;
          return Promise.resolve({ snapshot: atAttempt(matrixFailed, 1) });
        }
        return Promise.resolve({ snapshot: atAttempt(matrixPassed, 2) });
      });
      const rerunFailedJobs = jest.fn(() => {
        requested = true;
        return Promise.resolve({ attempt: 2 });
      });
      const env = 'TICK_MS=1\nPIPELINE_START_TIMEOUT_MS=50\nPIPELINE_TIMEOUT_MS=1500\n';
      const clock = fakeWait();
      const app = await boot(root, read, trace(), env, undefined, clock, { rerunFailedJobs });
      try {
        await seed(app, KEY, `${one}sha: ${SHA_A}\n`);
        await seedBacklogTask(app, KEY);
        const result = await app.get(PipelineService).step('pipeline', KEY, { auto: true, startBy: 'machine' });
        expect(result.exitCode).toBe(0);
        expect(rerunFailedJobs).toHaveBeenCalledTimes(1);
        expect(await app.get(DocumentRepository).latestBody(KEY, 'flaky')).toBe('flaky: unit (1)');
        expect((await app.get(RunRepository).findRun(KEY))?.currentStep).not.toBe('implement');
      } finally {
        await app.close();
      }
    });

    it('waits for the attempt the commit step started when its first look still shows the failed run', async () => {
      const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-commit-rerun-lag-'));
      const atAttempt = (snapshot: typeof matrixFailed, attempt: number) => ({
        ...snapshot,
        runs: snapshot.runs.map((run) => ({ ...run, attempt })),
      });
      const read = jest
        .fn()
        .mockResolvedValueOnce({ snapshot: atAttempt(matrixFailed, 1) })
        .mockResolvedValue({ snapshot: atAttempt(matrixPassed, 2) });
      const rerunFailedJobs = jest.fn(() => Promise.resolve({ attempt: 3 }));
      const env = 'TICK_MS=1\nPIPELINE_START_TIMEOUT_MS=50\nPIPELINE_TIMEOUT_MS=1500\n';
      const clock = fakeWait();
      const app = await boot(root, read, trace(), env, undefined, clock, { rerunFailedJobs });
      try {
        await seed(app, KEY, `${one}sha: ${SHA_A}\nrerun: group/demo 9 2\n`);
        const run = (await app.get(RunRepository).findRun(KEY))!;
        await app.get(DocumentRepository).putDocument(run, 'pipeline_log', FAILED_UNIT_1_OF_9);
        const result = await app.get(PipelineService).step('pipeline', KEY, { auto: true, startBy: 'machine' });
        expect(result.message).not.toContain('pipeline already failed for this commit');
        expect(rerunFailedJobs).not.toHaveBeenCalled();
        expect(read).toHaveBeenCalledTimes(2);
        expect((await app.get(RunRepository).findRun(KEY))?.currentStep).not.toBe('implement');
      } finally {
        await app.close();
      }
    });

    it('returns the run to implement when the re-run fails again, also for an automatic visit', async () => {
      const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-rerun-fail-'));
      const read = jest.fn(() => Promise.resolve({ snapshot: matrixFailed }));
      const rerunFailedJobs = jest.fn(() => Promise.resolve({ attempt: 2 }));
      const app = await boot(root, read, trace(), undefined, undefined, undefined, { rerunFailedJobs });
      try {
        await seed(app, KEY, `${one}sha: ${SHA_A}\n`);
        const result = await app.get(PipelineService).step('pipeline', KEY, { auto: true });
        expect(result.exitCode).toBe(0);
        expect(result.message).not.toContain('pipeline already failed for this commit');
        expect(rerunFailedJobs).toHaveBeenCalledTimes(1);
        expect(read).toHaveBeenCalledTimes(2);
        const run = await app.get(RunRepository).findRun(KEY);
        expect(run?.currentStep).toBe('implement');
        expect(run?.attemptsPipeline).toBe(1);
        expect(await records(app)).toHaveLength(0);
      } finally {
        await app.close();
      }
    });

    it('returns the run to implement at once with the failed log when every job of a matrix failed', async () => {
      const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-rerun-whole-'));
      const read = jest.fn(() => Promise.resolve({ snapshot: wholeFailed }));
      const rerunFailedJobs = jest.fn(() => Promise.resolve({ attempt: 2 }));
      const app = await boot(root, read, trace(), undefined, undefined, undefined, { rerunFailedJobs });
      try {
        await seed(app, KEY, `${one}sha: ${SHA_A}\n`);
        const result = await app.get(PipelineService).step('pipeline', KEY, { auto: true });
        expect(result.exitCode).toBe(0);
        expect(rerunFailedJobs).not.toHaveBeenCalled();
        expect(read).toHaveBeenCalledTimes(1);
        const run = await app.get(RunRepository).findRun(KEY);
        expect(run?.currentStep).toBe('implement');
        expect(run?.attemptsPipeline).toBe(1);
        const log = await app.get(DocumentRepository).latestBody(KEY, 'pipeline_log');
        expect(log).toContain('job: unit (1)');
        expect(log).toContain('unit.test.ts seed 20260101 failed');
        expect(await records(app)).toHaveLength(0);
      } finally {
        await app.close();
      }
    });

    it('starts the failed jobs again for a Resume of a run whose failed job has no passed sibling', async () => {
      const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-rerun-resume-'));
      const failed = ciShot('failed', [[5, 'unit', 'failed']]);
      const read = jest.fn(() => Promise.resolve({ snapshot: failed }));
      const rerunFailedJobs = jest.fn(() => Promise.resolve({ attempt: 2 }));
      const app = await boot(root, read, trace(), undefined, undefined, undefined, { rerunFailedJobs });
      try {
        await seed(app, KEY, `${one}sha: ${SHA_A}\n`);
        const result = await app.get(PipelineService).step('pipeline', KEY);
        expect(result.exitCode).toBe(0);
        expect(rerunFailedJobs).toHaveBeenCalledTimes(1);
        expect(read).toHaveBeenCalledTimes(2);
        expect((await app.get(RunRepository).findRun(KEY))?.currentStep).toBe('implement');
      } finally {
        await app.close();
      }
    });

    it('does not ask the host again on a second automatic visit of the same commit and failed jobs', async () => {
      const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-rerun-again-'));
      const read = jest.fn(() => Promise.resolve({ snapshot: matrixFailed }));
      const rerunFailedJobs = jest.fn(() => Promise.resolve({ attempt: 2 }));
      const app = await boot(root, read, trace(), undefined, undefined, undefined, { rerunFailedJobs });
      try {
        await seed(app, KEY, `${one}sha: ${SHA_A}\n`);
        const run = (await app.get(RunRepository).findRun(KEY))!;
        await app.get(DocumentRepository).putDocument(run, 'pipeline_log', FAILED_UNIT_1_OF_9);
        const result = await app.get(PipelineService).step('pipeline', KEY, { auto: true });
        expect(rerunFailedJobs).not.toHaveBeenCalled();
        expect(result.message).toContain('pipeline already failed for this commit');
      } finally {
        await app.close();
      }
    });

    it('asks the host once more when the latest failed log is another pipeline, a new commit', async () => {
      const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-rerun-new-'));
      const read = jest.fn(() => Promise.resolve({ snapshot: matrixFailed }));
      const rerunFailedJobs = jest.fn(() => Promise.resolve({ attempt: 2 }));
      const app = await boot(root, read, trace(), undefined, undefined, undefined, { rerunFailedJobs });
      try {
        await seed(app, KEY, `${one}sha: ${SHA_A}\n`);
        const run = (await app.get(RunRepository).findRun(KEY))!;
        await app
          .get(DocumentRepository)
          .putDocument(run, 'pipeline_log', FAILED_UNIT_1_OF_9.replace('pipeline: 9', 'pipeline: 8'));
        await app.get(PipelineService).step('pipeline', KEY, { auto: true });
        expect(rerunFailedJobs).toHaveBeenCalledWith('group/demo', 9);
        expect(rerunFailedJobs).toHaveBeenCalledTimes(1);
      } finally {
        await app.close();
      }
    });

    it('starts the failed jobs again for a Resume even when the latest failed log names them', async () => {
      const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-rerun-again-resume-'));
      const read = jest.fn(() => Promise.resolve({ snapshot: ciShot('failed', [[5, 'unit', 'failed']]) }));
      const rerunFailedJobs = jest.fn(() => Promise.resolve({ attempt: 2 }));
      const app = await boot(root, read, trace(), undefined, undefined, undefined, { rerunFailedJobs });
      try {
        await seed(app, KEY, `${one}sha: ${SHA_A}\n`);
        const run = (await app.get(RunRepository).findRun(KEY))!;
        await app
          .get(DocumentRepository)
          .putDocument(run, 'pipeline_log', FAILED_UNIT_1_OF_9.replace('unit (1)', 'unit'));
        await app.get(PipelineService).step('pipeline', KEY);
        expect(rerunFailedJobs).toHaveBeenCalledTimes(1);
      } finally {
        await app.close();
      }
    });
  });

  it('returns a red run to the agent when its failed test has records on two other runs and on main', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-flaky-red-'));
    const read = jest.fn(() => Promise.resolve({ snapshot: ciShot('failed', [[5, 'unit', 'failed']]) }));
    const app = await boot(
      root,
      read,
      jest.fn(() => Promise.resolve({ trace: 'boom\n' })),
    );
    try {
      await seed(app, KEY, `${one}sha: ${SHA_A}\n`);
      await app.get(FlakyTestRepository).record({ ...earlier });
      await app.get(FlakyTestRepository).record({ ...earlier, runId: 'PROJ-2', ref: 'main' });
      const result = await app.get(PipelineService).step('pipeline', KEY);
      expect(result.message).not.toContain('TEST_FLAKY');
      const run = await app.get(RunRepository).findRun(KEY);
      expect(JSON.parse(run?.stateReason ?? '{}').code).not.toBe('TEST_FLAKY');
      expect(await app.get(DocumentRepository).latestBody(KEY, 'return')).not.toBeNull();
    } finally {
      await app.close();
    }
  });
});
