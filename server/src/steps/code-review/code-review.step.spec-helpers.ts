import 'reflect-metadata';
import { storeRun } from '../../testing/store-run.spec-helpers';

import { EventEmitter } from 'events';

import { Test } from '@nestjs/testing';

import { mkdirSync, writeFileSync } from 'fs';

import { join } from 'path';

import { PassThrough } from 'stream';

import { SwarmloopConfigModule } from '../../config/config.module';
import { writeEnvOverrides } from '../../testing/env.spec-helpers';
import { git, repoTemplate } from '../../testing/git-fixture';
import { seedMigratedDatabase } from '../../testing/migrated-database.spec-helpers';

import { RunRepository } from '../../history/runs/run.repository';

import { DocumentRepository } from '../../history/documents/document.repository';

import type { AgentRunResult } from '../../agent/run/runner';

import { AGENT_RUNNER } from '../../agent/run/runner';

import type { ReviewReportResult } from '../../agent-result/definitions/review-report';
import type { ReviewResult } from '../../agent-result/definitions/review';
import { CODE_REVIEWERS } from '../../contract/steps/steps';
import { checkedSections, resultAnswer } from '../../testing/result-answer';

export { checkedSections };

import { PipelineModule } from '../../pipeline/pipeline.module';

import { SandboxService } from '../../sandbox/sandbox.service';

export const REFUSED_WRITE = JSON.stringify({
  type: 'system',
  subtype: 'permission_denied',
  tool_name: 'Write',
  message: 'Cannot write to /work/billing-api/a.php while in plan mode.',
});

/**
 * A reviewer's final text: prose, then its result block. A step or name of a reviewer with sections adds them; `extra`
 * sets or replaces any field of the result, such as the review text of a later round.
 */
export function reply(
  step: string,
  decision: 'ok' | 'return',
  reason?: string,
  extra: Partial<ReviewResult> = {},
): string {
  return resultAnswer(step, {
    decision,
    review: step,
    summary: [step],
    ...checkedSections(step),
    ...(reason ? { reason } : {}),
    ...extra,
  });
}

/** The report's final text: prose, then its result block. */
export function reportReply(text = 'The checks are in.', parts: Partial<ReviewReportResult> = {}): string {
  return resultAnswer(text, {
    line: text,
    done: ['changed the field'],
    worthALook: [],
    notes: Object.fromEntries(CODE_REVIEWERS.map((name) => [name, text])),
    risk: 'low',
    riskReason: 'a small change',
    ...parts,
  });
}

export function result(responseText: string, step = 'code-review'): AgentRunResult {
  const now = new Date().toISOString();
  return {
    responseText,
    chatId: step,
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

/** The answer of a code-review launch by its step: the report's parts for the report, a decision for a reviewer. */
export function answerFor(step: string, decision: 'ok' | 'return' = 'ok'): string {
  return step.endsWith('report') ? reportReply() : reply(step, decision);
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

export async function seed(app: Awaited<ReturnType<typeof boot>>, key: string, attemptsReview = 0): Promise<void> {
  const runs = app.get(RunRepository);
  const documents = app.get(DocumentRepository);
  const seeded = await runs.begin(key, 'code-review');
  seeded.status = 'waiting';
  seeded.currentStep = 'implement-improve';
  seeded.attemptsReview = attemptsReview;
  await storeRun(runs, seeded);
  await documents.putDocument(seeded, 'requirements', `${JSON.stringify({ prompt: 'Ship the field\n' })}\n`);
  await documents.putDocument(seeded, 'repos', 'billing-api\n');
  await documents.putDocument(seeded, 'implementation', '- changed the field parser\n');
}

export async function bootLive(root: string, spawn: jest.Mock): ReturnType<typeof boot> {
  mkdirSync(join(root, 'data'), { recursive: true });
  await seedMigratedDatabase(root);
  return Test.createTestingModule({
    imports: [SwarmloopConfigModule.forRoot(join(root, '.env')), PipelineModule],
  })
    .overrideProvider(SandboxService)
    .useValue({
      assertReady: jest.fn().mockResolvedValue(undefined),
      spawn,
      stats: jest.fn().mockResolvedValue({ cpuPercent: 0, rssBytes: 0 }),
      kill: jest.fn().mockResolvedValue(undefined),
    })
    .compile();
}

export function reviewSpawn(succeedOn: number): jest.Mock {
  let behavior = 0;
  return jest.fn(async (launch: { step: string }) => {
    if (launch.step === 'code-review-behavior') {
      behavior += 1;
      if (succeedOn > 0 && behavior >= succeedOn) {
        return fakeChild([doneStream(reply('code-review-behavior', 'ok'))], 0);
      }
      return fakeChild([chatStream('behavior-chat', `behavior-attempt-${behavior}`)], 0);
    }
    if (launch.step === 'code-review-report') {
      return fakeChild([doneStream(reportReply())], 0);
    }
    const name = launch.step.replace('code-review-', '');
    return fakeChild([doneStream(reply(name, 'ok'))], 0);
  });
}

export function launches(spawn: jest.Mock, step: string): unknown[][] {
  return spawn.mock.calls.filter((call) => (call[0] as { step?: string }).step === step);
}

export function launchedPrompt(call: unknown[] | undefined): string {
  const command = (call?.[0] as { command?: string[] } | undefined)?.command ?? [];
  return command[command.length - 1] ?? '';
}

export function resumeArg(call: unknown[] | undefined): string | null {
  const command = (call?.[0] as { command?: string[] } | undefined)?.command ?? [];
  const at = command.indexOf('--resume');
  return at < 0 ? null : (command[at + 1] ?? null);
}

export function chatStream(chatId: string, note?: string): string {
  const noteLine = note ? `${JSON.stringify({ type: 'thinking', text: note })}\n` : '';
  return `${noteLine}${JSON.stringify({ session_id: chatId })}\n`;
}

export function doneStream(text: string): string {
  return `${JSON.stringify({ type: 'result', result: text })}\n`;
}

export function fakeChild(chunks: string[], code: number): EventEmitter {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const child = new EventEmitter();
  for (const chunk of chunks) {
    stdout.write(chunk);
  }
  const on = child.on.bind(child);
  child.on = ((event: string | symbol, listener: (...args: unknown[]) => void) => {
    const returned = on(event, listener);
    if (event === 'close') {
      setImmediate(() => child.emit('close', code));
    }
    return returned;
  }) as typeof child.on;
  return Object.assign(child, { stdout, stderr, containerName: 'box', kill: () => true });
}

export async function writeEnv(
  root: string,
  checkoutsRoot?: string,
  maxLaunches = 3,
  reviewTimeout = 900000,
  overrides: Record<string, string> = {},
): Promise<void> {
  await writeEnvOverrides(root, {
    REQUIREMENTS_VIA: 'direct',
    GITLAB_BASE_URL: '',
    GITHUB_BASE_URL: '',
    CURSOR_API_KEY: 'test-key',
    MAX_RETURNS: '3',
    MAX_LAUNCHES: String(maxLaunches),
    MAX_RUN_USD: '25',
    CODE_REVIEW_TIMEOUT_MS: String(reviewTimeout),
    AGENTS_PLAN: 'cursor:opus-5.5-extra-high',
    AGENTS_IMPLEMENT: 'cursor:grok-4.7',
    AGENTS_REVIEW: 'cursor:opus-5.5-extra-high',
    SWARMLOOP_ROOT: root,
    ...(checkoutsRoot === undefined ? {} : { CHECKOUTS_ROOT: checkoutsRoot }),
    ...overrides,
  });
}

const branchTemplate = repoTemplate(({ clone }) => {
  writeFileSync(join(clone, 'README'), 'base\n');
  git(clone, ['add', 'README']);
  git(clone, ['-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', 'commit', '-m', 'base']);
  git(clone, ['checkout', '-b', 'feature/other']);
  writeFileSync(join(clone, 'NEXT'), 'other\n');
  git(clone, ['add', 'NEXT']);
  git(clone, ['-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', 'commit', '-m', 'other']);
  git(clone, ['push', '-u', 'origin', 'feature/other']);
  git(clone, ['checkout', '-b', 'dirty']);
  writeFileSync(join(clone, 'local.txt'), 'noise\n');
});

/** A clone on a dirty local branch whose origin holds main and feature/other, copied from a template built once per file. */
export function repoWithBranch(root: string, dirName: string): string {
  return branchTemplate(root, dirName).clone;
}
