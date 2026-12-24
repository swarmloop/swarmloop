import 'reflect-metadata';

import { Test, type TestingModule } from '@nestjs/testing';
import { CheckoutRepository } from '../../history/accounts/checkout.repository';

import { mkdirSync } from 'fs';

import { appendFile } from 'fs/promises';

import { basename, join } from 'path';

import { SwarmloopConfigModule } from '../../config/config.module';
import { writeEnvOverrides } from '../../testing/env.spec-helpers';
import { git } from '../../testing/git-fixture';
import { seedMigratedDatabase } from '../../testing/migrated-database.spec-helpers';

import { AppConfig } from '../../config/env/env';

import { Clock } from '../../core/clock';

import * as delays from '../../core/runtime/delay';

import { FakeClock } from '../../core/fake-clock.spec-helpers';

import { RunRepository } from '../../history/runs/run.repository';

import { stampStored } from '../shared/visits/gate.spec-helpers';
import { DocumentRepository } from '../../history/documents/document.repository';

import { PipelineModule } from '../../pipeline/pipeline.module';

import type { PipelineCheck, PipelineRef, PipelineJob, PipelineSnapshot } from '../../integrations/code-host/code-host';

import { CodeHostRegistry } from '../../integrations/code-host/code-host.registry';
import { RunHosts } from '../../integrations/code-host/run-hosts';

import { storeRun } from '../../testing/store-run.spec-helpers';

export const TOKEN = 'super-secret-token';

/** A git folder on `origin`; the checkout of the same name stores that origin, as the server does when a folder is added. */
export async function gitRepo(app: TestingModule, dir: string, origin: string): Promise<void> {
  mkdirSync(dir, { recursive: true });
  git(dir, ['init']);
  git(dir, ['remote', 'add', 'origin', origin]);
  await app.get(CheckoutRepository).saveCheckout(basename(dir), '', origin);
}

/** Stages everything in `cwd`, commits it as a test author and returns the new commit's sha. */
export function commitAll(cwd: string, message: string): string {
  git(cwd, ['add', '.']);
  git(cwd, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-m', message]);
  return git(cwd, ['rev-parse', 'HEAD']);
}

export const one = `project: group/demo\nref: feature/PROJ-300-ship\n`;

export const two = `${one}\nproject: group/web\nref: feature/PROJ-300-ship\n`;

export function shot(status: string, jobs: PipelineJob[], checks: PipelineCheck[] = []): PipelineSnapshot {
  const url = 'https://gitlab.example/group/demo/-/pipelines/9';
  return { id: 9, status, url, jobs, runs: [{ id: 9, status, url, jobs }], checks };
}

/** A check that no workflow ran, such as code scanning or a commit status of another app. */
export function appCheck(overrides: Partial<PipelineCheck> = {}): PipelineCheck {
  return {
    id: 31,
    name: 'Code scanning results',
    app: 'CodeQL',
    status: 'failed',
    durationMs: 0,
    url: 'https://github.example/group/demo/pull/1/checks',
    summary: '',
    annotations: [],
    workflow: false,
    counts: true,
    ...overrides,
  };
}

/** A finished job of a workflow run that counts, with the timing a code host gives it. */
export function workflowCheck(overrides: Partial<PipelineCheck> = {}): PipelineCheck {
  return {
    id: 5,
    name: 'unit',
    app: 'GitLab CI',
    status: 'success',
    durationMs: 90000,
    url: 'https://gitlab.example/group/demo/-/jobs/5',
    summary: '',
    annotations: [],
    workflow: true,
    counts: true,
    jobId: 5,
    queuedMs: 4000,
    startedAt: '2026-12-20T09:00:04.000Z',
    endedAt: '2026-12-20T09:01:34.000Z',
    ...overrides,
  };
}

/** The snapshot of a commit whose workflow run is `runStatus` and whose other checks are `checks`. */
export function withChecks(runStatus: string, checks: PipelineCheck[]): PipelineSnapshot {
  const base = shot(runStatus, []);
  const red = checks.find((check) => !check.workflow && check.status === 'failed');
  const statuses = [runStatus, ...checks.map((check) => check.status)];
  const status = ['failed', 'running'].find((wanted) => statuses.includes(wanted)) ?? 'success';
  return { ...base, status: runStatus === 'failed' ? 'failed' : status, id: red ? red.id : base.id, checks };
}

export function job(id: number, name: string, allowFailure: boolean, status = 'failed'): PipelineJob {
  return { id, name, stage: 'test', status, allowFailure };
}

export function restore(key: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
}

/** A clock that the step's waits advance, so a spec never waits in wall time. Restore with jest.restoreAllMocks(). */
export function fakeWait(): FakeClock {
  const clock = new FakeClock();
  jest.spyOn(delays, 'delay').mockImplementation((ms) => {
    clock.advance(ms);
    return Promise.resolve();
  });
  return clock;
}

export async function boot(
  root: string,
  read: jest.Mock,
  trace: jest.Mock,
  extra = 'PIPELINE_TIMEOUT_MS=0\n',
  cancel: jest.Mock = jest.fn(() => Promise.resolve()),
  clock?: Clock,
  infra: {
    readBranchHead?: jest.Mock;
    readDefaultHead?: jest.Mock;
    readBranchHasPipeline?: jest.Mock;
    ciEnabled?: jest.Mock;
    rerunFailedJobs?: jest.Mock;
    readRunNotes?: jest.Mock;
    setDraft?: jest.Mock;
    updateMergeRequest?: jest.Mock;
  } = {},
) {
  await writeEnvOverrides(root, {
    REQUIREMENTS_VIA: 'direct',
    GITLAB_BASE_URL: 'https://gitlab.example',
    GITLAB_TOKEN: TOKEN,
    GITHUB_BASE_URL: '',
    MAX_RETURNS: '3',
    MAX_RUN_USD: '25',
    AGENTS_PLAN: 'cursor:opus-5.5-extra-high',
    AGENTS_IMPLEMENT: 'cursor:grok-4.7',
    AGENTS_REVIEW: 'cursor:opus-5.5-extra-high',
    SWARMLOOP_ROOT: root,
  });
  await appendFile(join(root, '.env'), extra);
  await seedMigratedDatabase(root);
  const builder = Test.createTestingModule({
    imports: [SwarmloopConfigModule.forRoot(join(root, '.env')), PipelineModule],
  });
  if (clock) {
    builder.overrideProvider(Clock).useValue(clock);
  }
  return builder
    .overrideProvider(CodeHostRegistry)
    .useFactory({
      factory: (config: AppConfig, clock: Clock) => {
        const registry = CodeHostRegistry.create(config.env, clock);
        jest.spyOn(RunHosts.prototype, 'byName').mockReturnValue({
          findMergeRequest: jest.fn(),
          openMergeRequest: jest.fn(),
          readBranchHead: jest.fn((ref: PipelineRef) => Promise.resolve({ sha: ref.sha ?? '' })),
          readBranchPipeline: read,
          readDefaultHead: jest.fn((project: string) => Promise.resolve({ branch: 'main', sha: `${project}-main` })),
          ciEnabled: jest.fn(() => Promise.resolve(true)),
          readBranchHasPipeline: jest.fn(() => Promise.resolve({ found: true })),
          readJobTrace: trace,
          cancelPipeline: cancel,
          diagnoseMissingPipeline: () => Promise.resolve({ reason: null }),
          ...infra,
        } as never);
        return registry;
      },
      inject: [AppConfig, Clock],
    })
    .compile();
}

export async function seed(
  app: Awaited<ReturnType<typeof boot>>,
  key: string,
  body = one,
  attemptsPipeline = 0,
): Promise<void> {
  const runs = app.get(RunRepository);
  const documents = app.get(DocumentRepository);
  const seeded = await runs.begin(key, 'pipeline');
  seeded.status = 'waiting';
  seeded.currentStep = 'commit';
  seeded.codeHost = 'gitlab';
  seeded.attemptsPipeline = attemptsPipeline;
  await storeRun(runs, seeded);
  await documents.putDocument(seeded, 'pipeline_ref', body);
}

/** The review report and the published refs of a run that passed code-review on the worktrees of `repos`. */
export async function stampSettled(app: Awaited<ReturnType<typeof boot>>, key: string, repos: string[]): Promise<void> {
  const run = (await app.get(RunRepository).findRun(key))!;
  await app.get(DocumentRepository).putDocument(run, 'review_report', 'Ships the field.\n');
  for (const kind of ['pipeline_ref', 'review_report']) {
    await stampStored(app, run, kind, repos);
  }
}
