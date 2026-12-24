import { mkdirSync } from 'fs';
import { writeFileSync } from 'fs';
import { writeFile } from 'fs/promises';
import { join } from 'path';
import { Test, type TestingModule } from '@nestjs/testing';
import { SwarmloopConfigModule } from '../../config/config.module';
import { RunRepository } from '../../history/runs/run.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import type { AgentRunResult } from '../../agent/run/runner';
import { AGENT_RUNNER } from '../../agent/run/runner';
import { PipelineModule } from '../../pipeline/pipeline.module';
import { SandboxService } from '../../sandbox/sandbox.service';
import { resultAnswer } from '../../testing/result-answer';
import { databaseEnvText, seedMigratedDatabase } from '../../testing/migrated-database.spec-helpers';
import { storeRun } from '../../testing/store-run.spec-helpers';
import type { Mechanism } from '../../agent-result/definitions/plan/mechanisms';
import { ARTIFACTS } from '../contract/artifacts';
import { git } from '../../testing/git-fixture';
import { gitWorktree } from '../../testing/git-worktree.spec-helpers';

export async function seed(app: Awaited<ReturnType<typeof boot>>, root: string, key: string): Promise<void> {
  mkdirSync(join(root, 'worktrees', key, 'billing-api'), { recursive: true });
  const runs = app.get(RunRepository);
  const documents = app.get(DocumentRepository);
  const seeded = await runs.begin(key, 'prepare');
  seeded.status = 'waiting';
  seeded.currentStep = 'research';
  await storeRun(runs, seeded);
  await documents.putDocument(seeded, 'requirements', '{"prompt":"ship the field"}\n');
}

/** The research block a finished step ends with; `over` replaces fields. */
export function research(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    summary: ['looking'],
    questions: [],
    impact: [],
    mechanisms: [],
    requirements: [{ id: 'R1', text: 'ship the field' }],
    ...over,
  };
}

export function answer(over: Record<string, unknown> = {}): AgentRunResult {
  return result(resultAnswer('Done.', research(over)));
}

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

export async function boot(root: string, agent: jest.Mock) {
  await seedMigratedDatabase(root);
  return Test.createTestingModule({
    imports: [SwarmloopConfigModule.forRoot(join(root, '.env')), PipelineModule],
  })
    .overrideProvider(AGENT_RUNNER)
    .useValue({ run: agent })
    .overrideProvider(SandboxService)
    .useValue({ assertReady: jest.fn().mockResolvedValue(undefined) })
    .compile();
}

export async function writeEnv(root: string, overrides: Record<string, string> = {}): Promise<void> {
  await seedMigratedDatabase(root);
  const values: Record<string, string> = {
    REQUIREMENTS_VIA: 'direct',
    ISSUE_TRACKER: 'jira',
    JIRA_BASE_URL: '',
    JIRA_EMAIL: '',
    JIRA_API_TOKEN: '',
    GITLAB_BASE_URL: '',
    GITLAB_TOKEN: '',
    GITHUB_BASE_URL: '',
    GITHUB_TOKEN: '',
    CURSOR_API_KEY: 'test-key',
    ANTHROPIC_API_KEY: '',
    MAX_RETURNS: '3',
    MAX_LAUNCHES: '3',
    MAX_RUN_USD: '25',
    IDLE_TIMEOUT_MS: '900000',
    TICK_MS: '15000',
    REQUIREMENTS_TIMEOUT_MS: '600000',
    RESEARCH_TIMEOUT_MS: '900000',
    PLAN_TIMEOUT_MS: '1200000',
    IMPLEMENT_TIMEOUT_MS: '5400000',
    CODE_REVIEW_TIMEOUT_MS: '900000',
    MERGE_REQUEST_TIMEOUT_MS: '600000',
    PIPELINE_TIMEOUT_MS: '1800000',
    PIPELINE_START_TIMEOUT_MS: '180000',
    AGENTS_PLAN: 'cursor:opus-5.5-extra-high',
    AGENTS_IMPLEMENT: 'cursor:grok-4.7',
    AGENTS_REVIEW: 'cursor:opus-5.5-extra-high',
    SWARMLOOP_API_PORT: '3920',
    SWARMLOOP_API_HOST: '127.0.0.1',
    ...databaseEnvText(root),
    ...overrides,
    SWARMLOOP_ROOT: root,
  };
  await writeFile(
    join(root, '.env'),
    `${Object.entries(values)
      .map(([key, value]) => `${key}=${value}`)
      .join('\n')}\n`,
  );
}

/** Commits a manifest that names these screen pages in the worktree, as the steps read only the committed one. */
export function commitScreens(tree: string, ...pages: string[]): void {
  const size = { width: 20, height: 10 };
  const manifest = {
    version: 1,
    image: 'node:22',
    screens: {
      serve: 'npm start',
      url: 'http://localhost:3000',
      pages: pages.map((name) => ({ name, path: `/${name}`, sizes: [size] })),
    },
  };
  gitWorktree(tree);
  writeFileSync(join(tree, '.swarmloop.json'), JSON.stringify(manifest));
  git(tree, ['add', '.swarmloop.json']);
  git(tree, ['-c', 'user.email=a@b.c', '-c', 'user.name=a', 'commit', '-q', '-m', 'manifest']);
}

export const LIVE_MECHANISM: Mechanism = {
  name: 'live agent log',
  owner: ['step-documents.tsx'],
  rule: 'one stream of the log',
};

export const NEW_MECHANISM: Mechanism = {
  name: 'run eta',
  owner: [],
  rule: 'stored once per run',
  new: true,
  why: 'no owner stores it',
};

/** Stores the research result of a run with these mechanisms, as the research step does. */
export async function putResearch(app: TestingModule, key: string, mechanisms: Mechanism[]): Promise<void> {
  const run = await app.get(RunRepository).findRun(key);
  const value = { summary: ['looking'], questions: [], impact: [], mechanisms };
  await app
    .get(DocumentRepository)
    .putDocument(run!, ARTIFACTS.researchResult.kind, ARTIFACTS.researchResult.format(value));
}
