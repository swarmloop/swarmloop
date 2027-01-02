import 'reflect-metadata';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { AgentRunInput } from '../../agent/run/runner';
import { AppConfig } from '../../config/env/env';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { RunSettings } from '../../history/accounts/run-settings';
import { UserSettingRepository } from '../../history/accounts/user-setting.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import { EventRepository } from '../../history/documents/event.repository';
import { FlowRepository } from '../../history/documents/flow.repository';
import { StepEventLog } from '../../history/documents/step-event.log';
import { RunRepository } from '../../history/runs/run.repository';
import { VisitRepository } from '../../history/visits/visit.repository';
import { SandboxService } from '../../sandbox/sandbox.service';
import { gitWorktree } from '../../testing/git-worktree.spec-helpers';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { AgentDoor } from '../shared/agent-start/agent-door';
import { CheckoutService } from '../shared/git-work/checkout.service';
import { RepositoryAccess } from '../shared/git-work/repository-access';
import { agentLanguageRule } from '../shared/prompts/skill-prompt';
import { RunReport } from '../shared/reports/run-report';
import { StepKernel } from '../step-kernel';
import { CodeReviewStep } from './code-review.step';
import { answerFor, boot, result, seed, writeEnv } from './code-review.step.spec-helpers';

const KEY = 'PROJ-81';
const OLD_COPY = { main: { review: [{ runtime: 'claude' as const, model: 'old-review' }] } };

describe('code-review step reads the settings of its starter', () => {
  let root: string;
  let app: Awaited<ReturnType<typeof boot>> | undefined;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'swarmloop-review-settings-'));
    await writeEnv(root);
    gitWorktree(join(root, 'worktrees', KEY, 'billing-api'));
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
    await rm(root, { recursive: true, force: true });
  });

  it('launches the reviewers and the report on the saved review list and language, not the run copy', async () => {
    const agent = jest.fn(async (input: AgentRunInput) => result(answerFor(input.step), input.step));
    app = await boot(root, agent);
    await seed(app, KEY);
    const runs = app.get(RunRepository);
    const seeded = await runs.findRun(KEY);
    if (!seeded) throw new Error('no run');
    seeded.startedBy = 'ann';
    seeded.agents = OLD_COPY;
    await storeRun(runs, seeded);
    await app.get(UserSettingRepository).save('ann', {
      language: 'uk',
      agents: { main: { review: [{ runtime: 'codex', model: 'saved-review' }] } },
    });
    const step = new CodeReviewStep(
      new StepKernel(
        runs,
        app.get(DocumentRepository),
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
    await step.execute(KEY);
    const inputs = agent.mock.calls.map((call) => call[0]);
    expect(inputs.some((input) => input.step.endsWith('report'))).toBe(true);
    expect(inputs.length).toBeGreaterThan(1);
    for (const input of inputs) {
      expect({ step: input.step, runtime: input.runtime, model: input.model }).toEqual({
        step: input.step,
        runtime: 'codex',
        model: 'saved-review',
      });
      expect(input.instructions).toContain(agentLanguageRule('uk'));
    }
    expect((await runs.findRun(KEY))?.agents).toEqual(OLD_COPY);
  });
});
