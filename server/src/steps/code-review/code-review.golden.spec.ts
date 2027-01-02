import 'reflect-metadata';
import { gitWorktree } from '../../testing/git-worktree.spec-helpers';
import { RunSettings } from '../../history/accounts/run-settings';
import { StepKernel } from '../step-kernel';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import type { AgentRunInput } from '../../agent/run/runner';
import { RunReport } from '../shared/reports/run-report';
import { AgentDoor } from '../shared/agent-start/agent-door';
import { AppConfig } from '../../config/env/env';
import { StepEventLog } from '../../history/documents/step-event.log';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { DocumentRepository } from '../../history/documents/document.repository';
import { EventRepository } from '../../history/documents/event.repository';
import { FlowRepository } from '../../history/documents/flow.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { VisitRepository } from '../../history/visits/visit.repository';
import { SandboxService } from '../../sandbox/sandbox.service';
import { expectGolden, recordingDocuments, traceRun } from '../../testing/step-trace.spec-helpers';
import { CheckoutService } from '../shared/git-work/checkout.service';
import { RepositoryAccess } from '../shared/git-work/repository-access';
import { CodeReviewStep } from './code-review.step';
import { boot, reply, reportReply, result, seed, writeEnv } from './code-review.step.spec-helpers';

const KEY = 'PROJ-80';

describe('code-review step golden traces', () => {
  let root: string;
  let app: Awaited<ReturnType<typeof boot>> | undefined;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'swarmloop-review-golden-'));
    await writeEnv(root);
    gitWorktree(join(root, 'worktrees', KEY, 'billing-api'));
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
    await rm(root, { recursive: true, force: true });
  });

  /** `racing`: the reviewers fail together, so which of their call rows exist when the visit is stored is a race and the trace leaves the exchanges out. */
  async function golden(name: string, agent: jest.Mock, racing = false): Promise<void> {
    app = await boot(root, agent);
    await seed(app, KEY);
    const documents = recordingDocuments(app.get(DocumentRepository));
    const step = new CodeReviewStep(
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
      app.get(CheckoutService),
      app.get(SandboxService),
      app.get(AgentDoor),
      app.get(RunReport),
      app.get(RepositoryAccess),
    );
    const done = await step.execute(KEY);
    // The reviewers run inside the step: each of their visits shares the kinds the step read.
    const reads = Object.fromEntries(
      ['code-review', ...agent.mock.calls.map((call) => (call[0] as AgentRunInput).step)].map((s) => [
        s,
        documents.kinds,
      ]),
    );
    const trail = await traceRun(app.get(DataSource), KEY, reads);
    expectGolden(`code-review.${name}`, {
      result: { exitCode: done.exitCode, message: done.message },
      agentSteps: agent.mock.calls.map((call) => (call[0] as AgentRunInput).step).sort(),
      ...trail,
      ...(racing && { visits: trail.visits.map((visit) => ({ ...visit, exchanges: [] })) }),
    });
  }

  it('all reviewers ok', async () => {
    await golden(
      'all-ok',
      jest.fn(async (input: AgentRunInput) =>
        result(
          input.step.endsWith('report') ? reportReply('The change holds together.') : reply(input.step, 'ok'),
          input.step,
        ),
      ),
    );
  });

  it('one reviewer returns: waiting, moves to implement with a return document', async () => {
    await golden(
      'reviewer-returns',
      jest.fn(async (input: AgentRunInput) =>
        result(
          input.step.endsWith('report')
            ? reportReply('The change needs work.')
            : reply(input.step, input.step.endsWith('code') ? 'return' : 'ok'),
          input.step,
        ),
      ),
    );
  });

  it('a thrown SwarmloopError fails the visit with its message', async () => {
    await golden('swarmloop-error', jest.fn().mockRejectedValue(new SwarmloopError('reviewer refused')), true);
  });

  it('a plain Error from the agent fails the visit as "code-review failed"', async () => {
    await golden('plain-error', jest.fn().mockRejectedValue(new Error('spawn failed')), true);
  });
});
