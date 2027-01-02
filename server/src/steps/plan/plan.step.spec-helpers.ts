import { Test } from '@nestjs/testing';
import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { StoredAgents } from '../../contract/api';
import { SwarmloopConfigModule } from '../../config/config.module';
import { writeEnvOverrides } from '../../testing/env.spec-helpers';
import { UserSettingRepository } from '../../history/accounts/user-setting.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import type { AgentRunInput, AgentRunResult } from '../../agent/run/runner';
import { PipelineService } from '../../pipeline/pipeline.service';
import { AGENT_RUNNER } from '../../agent/run/runner';
import { PipelineModule } from '../../pipeline/pipeline.module';
import { SandboxService } from '../../sandbox/sandbox.service';
import { PLAN_CHANGE, resultAnswer } from '../../testing/result-answer';
import { seedSession } from '../../testing/memory-agent-steps';
import { AgentStepRepository } from '../../history/visits/agent-step.repository';
import { StepEventLog } from '../../history/documents/step-event.log';
import { seedMigratedDatabase } from '../../testing/migrated-database.spec-helpers';
import { AppConfig } from '../../config/env/env';
import { FakeScreenCapture } from '../../testing/fakes/fake-screen-capture';
import { SCREEN_CAPTURE, type ScreenCapture } from '../shared/screens/screen-capture';
import { storeRun } from '../../testing/store-run.spec-helpers';
import type { Mechanism } from '../../agent-result/definitions/plan/mechanisms';
import { ARTIFACTS } from '../contract/artifacts';

export function result(responseText: string): AgentRunResult {
  const now = new Date().toISOString();
  return {
    responseText,
    chatId: 'chat-1',
    tokensIn: 10,
    tokensOut: 4,
    usd: 0.01,
    killReason: null,
    exitCode: 0,
    resumed: false,
    calls: 1,
    samples: [],
    durationMs: 5,
    startedAt: now,
    finishedAt: now,
  };
}

/** The final answer of a plan that holds a checklist. */
export function planBlock(items: string[], extra: Record<string, unknown> = {}): string {
  return resultAnswer('Done.', {
    summary: ['why'],
    plan: items,
    change: PLAN_CHANGE,
    ...extra,
  });
}

/** The final answer of a plan that stops on questions. */
export function questionsBlock(questions: string[]): string {
  return resultAnswer('Done.', { summary: ['stopped'], questions, change: PLAN_CHANGE });
}

export async function boot(root: string, agent: jest.Mock, sandboxError?: Error, screenCapture?: ScreenCapture) {
  const assertReady = sandboxError ? jest.fn().mockRejectedValue(sandboxError) : jest.fn().mockResolvedValue(undefined);
  await seedMigratedDatabase(root);
  return Test.createTestingModule({
    imports: [SwarmloopConfigModule.forRoot(join(root, '.env')), PipelineModule],
  })
    .overrideProvider(AGENT_RUNNER)
    .useValue({ run: agent })
    .overrideProvider(SandboxService)
    .useValue({ assertReady })
    .overrideProvider(SCREEN_CAPTURE)
    .useFactory({
      factory: (config: AppConfig) => screenCapture ?? new FakeScreenCapture(config),
      inject: [AppConfig],
    })
    .compile();
}

export async function seed(app: Awaited<ReturnType<typeof boot>>, key: string, questions: string): Promise<void> {
  const runs = app.get(RunRepository);
  const documents = app.get(DocumentRepository);
  const seeded = await runs.begin(key, 'plan');
  seeded.status = 'waiting';
  seeded.currentStep = 'plan';
  await storeRun(runs, seeded);
  await documents.putDocument(seeded, 'requirements', '{"prompt":"ship the field"}\n');
  await documents.putDocument(seeded, 'repos', 'billing-api\n');
  await documents.putDocument(seeded, 'questions', questions);
}

/** Writes the settings of a plan spec. The server's `SPLIT` is `off` unless the spec lets the planner split. */
export async function writeEnv(root: string, planTimeout = 1200000, split: 'auto' | 'off' = 'off'): Promise<void> {
  await writeEnvOverrides(root, {
    REQUIREMENTS_VIA: 'direct',
    GITLAB_BASE_URL: '',
    GITHUB_BASE_URL: '',
    CURSOR_API_KEY: 'test-key',
    MAX_RETURNS: '3',
    MAX_RUN_USD: '25',
    PLAN_TIMEOUT_MS: String(planTimeout),
    AGENTS_PLAN: 'cursor:opus-5.5-extra-high',
    AGENTS_IMPLEMENT: 'cursor:grok-4.7',
    AGENTS_REVIEW: 'cursor:opus-5.5-extra-high',
    SPLIT: split,
    SWARMLOOP_ROOT: root,
  });
}

/** The plan chat a first visit left: its state folder and its stored session. */
export async function writeChat(
  app: { get(type: typeof AgentStepRepository): AgentStepRepository },
  root: string,
  key: string,
  runtime = 'cursor',
): Promise<void> {
  mkdirSync(join(root, 'data', 'runs', key, 'agent-state', 'plan'), { recursive: true });
  await seedSession(app.get(AgentStepRepository), key, 'plan', { runtime, chatId: 'chat-1' });
}

export const RULES = (chatRuntime: string) => ({ text: 'Keep it small.\n', chatRuntime });

export interface SplitOptions {
  split?: boolean;
  subtask?: boolean;
  /** Leaves the chat research shares with the plan step. */
  chat?: boolean;
  runtime?: string;
  /** The plan agent is Claude, the repository has this `AGENTS.md`, and the stored chat belongs to `chatRuntime`. */
  rules?: { text: string; chatRuntime: string };
  /** The agents its starter has saved, which the run's launches use. */
  agents?: StoredAgents;
  /** The mechanisms the run's research named, stored as its research result. */
  mechanisms?: Mechanism[];
}

/** The person whose saved agents a run of the helpers uses. */
const STARTER = 'ann';

/** What an older run carries from when it was created: a launch does not read it. */
const OLD_COPY: StoredAgents = {
  main: { plan: [{ runtime: 'cursor', model: 'old-plan' }] },
  subtask: { plan: [{ runtime: 'cursor', model: 'old-part-plan' }] },
};

export async function runSplit(key: string, answer: string, options: SplitOptions = {}) {
  const root = await mkdtemp(join(tmpdir(), 'swarmloop-plan-split-'));
  await writeEnv(root, undefined, (options.split ?? true) ? 'auto' : 'off');
  if (options.runtime) {
    const env = join(root, '.env');
    writeFileSync(env, readFileSync(env, 'utf8').replaceAll('=cursor:', `=${options.runtime}:`));
  }
  mkdirSync(join(root, 'worktrees', key, 'billing-api'), { recursive: true });
  if (options.rules) {
    writeFileSync(join(root, 'worktrees', key, 'billing-api', 'AGENTS.md'), options.rules.text);
  }
  const agent = jest.fn().mockResolvedValue(result(answer));
  const app = await boot(root, agent);
  try {
    if (options.chat) {
      await writeChat(app, root, key, options.rules?.chatRuntime);
    }
    const runs = app.get(RunRepository);
    await seed(app, key, '');
    const seeded = (await runs.findRun(key))!;
    if (options.mechanisms) {
      const value = { summary: ['looking'], questions: [], impact: [], mechanisms: options.mechanisms };
      await app
        .get(DocumentRepository)
        .putDocument(seeded, ARTIFACTS.researchResult.kind, ARTIFACTS.researchResult.format(value));
    }
    const parent = options.subtask ? await runs.openWaiting(`${key}-parent`, '/target') : null;
    // The starter's saved choice is what a launch uses; the run keeps an older copy, which it ignores.
    const saved =
      options.agents ?? (options.rules ? { main: { plan: [{ runtime: 'claude', model: 'm-claude' }] } } : null);
    if (saved) {
      await app.get(UserSettingRepository).save(STARTER, { agents: saved });
    }
    if (parent && saved) {
      await storeRun(runs, { ...parent, startedBy: STARTER });
    }
    await storeRun(runs, {
      ...seeded,
      ...(saved ? { startedBy: STARTER, agents: OLD_COPY } : {}),
      ...(parent ? { parentRunId: parent.id, taskId: 't1' } : {}),
    });
    const done = await app.get(PipelineService).step('plan', key);
    const documents = app.get(DocumentRepository);
    const events = await app.get(StepEventLog).page(seeded.id, { step: 'plan', limit: 500 });
    const finished = events.events.find((event) => event.kind === 'attempt.finished');
    return {
      done,
      facts: finished?.kind === 'attempt.finished' ? finished.facts : undefined,
      input: agent.mock.calls[0]?.[0] as AgentRunInput,
      run: await runs.findRun(key),
      subtasks: await documents.latestBody(key, 'subtasks'),
      contract: await documents.latestBody(key, 'contract'),
      requirements: await documents.latestBody(key, 'requirements'),
    };
  } finally {
    await app.close();
  }
}
