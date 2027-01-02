import { EnvironmentService } from '../../environment/environment.service';
import { CheckoutRepository } from '../../history/accounts/checkout.repository';
import { RunSettings } from '../../history/accounts/run-settings';
import 'reflect-metadata';
import { StepKernel } from '../step-kernel';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { AppConfig } from '../../config/env/env';
import { StepEventLog } from '../../history/documents/step-event.log';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { CodeHostRegistry } from '../../integrations/code-host/code-host.registry';
import { RunStop } from '../../agent/run/stop';
import { DocumentRepository } from '../../history/documents/document.repository';
import { CiJobRepository } from '../../history/checks-figures/ci-job.repository';
import { EventRepository } from '../../history/documents/event.repository';
import { FlakyRecorder } from '../shared/reports/flaky-recorder';
import { FlowRepository } from '../../history/documents/flow.repository';
import { RepositoryAccess } from '../shared/git-work/repository-access';
import { RunRepository } from '../../history/runs/run.repository';
import { VisitRepository } from '../../history/visits/visit.repository';
import { expectGolden, recordingDocuments, traceRun } from '../../testing/step-trace.spec-helpers';
import { RunRebase } from '../run-rebase';
import { PipelineStep } from './pipeline.step';
import { boot, job, one, seed, shot } from './pipeline.step.spec-helpers';

const KEY = 'PROJ-300';

describe('pipeline step golden traces', () => {
  let root: string;
  let app: Awaited<ReturnType<typeof boot>> | undefined;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'swarmloop-pipe-golden-'));
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
    await rm(root, { recursive: true, force: true });
  });

  async function golden(
    name: string,
    read: jest.Mock,
    trace: jest.Mock = jest.fn(),
    body = one,
    infra: Parameters<typeof boot>[6] = {},
  ): Promise<void> {
    app = await boot(root, read, trace, undefined, undefined, undefined, infra);
    await seed(app, KEY, body);
    const documents = recordingDocuments(app.get(DocumentRepository));
    const step = new PipelineStep(
      new StepKernel(
        app.get(RunRepository),
        documents,
        app.get(VisitRepository),
        app.get(FlowRepository),
        new FakeClock(),
        app.get(AppConfig),
        app.get(StepEventLog),
        app.get(RunSettings),
      ),
      app.get(EventRepository),
      app.get(CodeHostRegistry),
      app.get(RunRebase),
      app.get(RunStop),
      app.get(EnvironmentService),
      app.get(FlakyRecorder),
      app.get(CheckoutRepository),
      app.get(CiJobRepository),
      app.get(RepositoryAccess),
    );
    const result = await step.execute(KEY);
    const trail = await traceRun(app.get(DataSource), KEY, { pipeline: documents.kinds });
    expectGolden(`pipeline.${name}`, { result: { exitCode: result.exitCode, message: result.message }, ...trail });
  }

  it('passed: finishes the run', async () => {
    await golden(
      'passed',
      jest.fn(() => Promise.resolve({ snapshot: shot('success', [job(8, 'lint', true)]) })),
    );
  });

  it('failed: runs the failed job again once, then returns to implement with the job log', async () => {
    await golden(
      'failed',
      jest.fn(() =>
        Promise.resolve({
          snapshot: shot('failed', [job(7, 'unit', false), job(8, 'lint', true)]),
        }),
      ),
      jest.fn((_project: string, jobId: number) => Promise.resolve({ trace: `log ${jobId}\n` })),
      one,
      { rerunFailedJobs: jest.fn(() => Promise.resolve({ attempt: 2 })) },
    );
  });

  it('a thrown SwarmloopError fails the visit with its message', async () => {
    await golden('swarmloop-error', jest.fn(), jest.fn(), '');
  });

  it('a plain Error from the host fails the visit as "pipeline failed"', async () => {
    await golden('plain-error', jest.fn().mockRejectedValue(new Error('socket hang up')));
  });
});
