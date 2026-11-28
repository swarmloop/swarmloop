import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { REASON, STOP_NOTE } from '../contract/run-state';
import { ERROR_CODES } from '../contract/error-codes';
import { FakeClock } from '../core/fake-clock.spec-helpers';
import { GitRulesError, SwarmloopError } from '../core/swarmloop-error';
import { StepStopped } from '../agent/step-stopped';
import { ChecksStopped } from '../environment/check-pool';
import { ContainerDropped } from '../sandbox/container-gate';
import type { RunEntity } from '../history/entities';
import { repositoryVisit } from '../history/repository.spec-helpers';
import { refusedRoute, StartRefused } from './shared/start-refused';
import type { StepName } from '../contract/steps';
import type { OpenedStep } from './step-run';
import { closeStep } from './step-run';
import { errorEnd } from './step-error-end';
import { checkRepeatedBlock } from './implement/implement-record';
import { blockedEnd } from './pipeline/pipeline-result';
import { flakyBlock } from './pipeline/pipeline-red';
import type { StepResult } from './contract/step-contract';
import type { StepContext } from './base-step';
import { automaticRebase } from './pipeline/pipeline-rebase';
import { writeRunState } from '../history/run-state';

function storedCode(run: Pick<RunEntity, 'stateReason'>): string | undefined {
  return (JSON.parse(run.stateReason ?? '{}') as { code?: string }).code;
}

/** Closes a visit the way a step does and returns the code the run stored with its blocked status. */
async function closeBlocked(step: StepName, code: string | undefined): Promise<string | undefined> {
  const run = { id: 1, key: 'K-1', status: 'running', currentStep: step } as RunEntity;
  await closeStep({
    runs: { change: jest.fn(), notify: jest.fn() } as never,
    visits: { finalize: jest.fn().mockResolvedValue(null) } as never,
    flows: { activePhases: jest.fn().mockResolvedValue(['planning', 'implementation', 'review', 'ci']) } as never,
    root: '/tmp',
    clock: {} as never,
    run,
    attemptId: 'attempt-1',
    previousStep: step,
    previousStatus: 'running',
    step,
    outcome: 'blocked',
    visit: repositoryVisit(),
    line: 'blocked',
    exitCode: 1,
    code,
  });
  expect(run.status).toBe('blocked');
  return storedCode(run);
}

async function afterErrorEnd(error: unknown, step: StepName): Promise<string | undefined> {
  const end = errorEnd(error, '10:00', new FakeClock(), { RECONCILE_MS: 1000 });
  expect(end?.outcome).toBe('blocked');
  return closeBlocked(step, end?.code);
}

async function afterRoute(result: StepResult, step: StepName): Promise<string | undefined> {
  expect(result.route.to).toBe('block');
  return closeBlocked(step, result.route.to === 'block' ? result.route.code : undefined);
}

/** A run the way the table of stored states has it, with the code its status was written with. */
function storedRun(status: Parameters<typeof writeRunState>[1]['status'], code: string, step = 'implement'): RunEntity {
  const run = { id: 1, key: 'KEY-1', status: 'running', currentStep: step } as RunEntity;
  writeRunState(run, { status, reason: { code, message: 'stored' } });
  return run;
}

/** Fakes a repository whose release stores the change on the run and records it. */
function releasing(run: RunEntity): {
  findRun: jest.Mock;
  release: jest.Mock;
  change: jest.Mock;
  released: RunEntity;
} {
  const released = run;
  return {
    findRun: jest.fn().mockResolvedValue(run),
    release: jest.fn(
      async (_run: RunEntity, change: { status: 'blocked'; reason?: { code: string; message: string } }) => {
        writeRunState(released, { status: change.status, reason: change.reason });
        return released;
      },
    ),
    change: jest.fn(async (_key: string, apply: (row: RunEntity) => void) => {
      apply(released);
      return released;
    }),
    released,
  };
}

const OPENED = { startedAt: '10:00' } as OpenedStep;

const WRITERS: [string, () => Promise<string | undefined>, string][] = [
  ['errorEnd for a Stop', () => afterErrorEnd(new StepStopped(), 'implement'), REASON.stopped],
  ['errorEnd for a stop with a message', () => afterErrorEnd(new StepStopped([], 'why'), 'implement'), REASON.stopped],
  [
    'the missing-credential stop at a step',
    () => afterErrorEnd(new StepStopped([], 'no key', null), 'implement'),
    REASON.blocked,
  ],
  [
    'the missing-credential stop at a loop step',
    () => afterErrorEnd(new StepStopped([], 'no key', null), 'checks'),
    REASON.loopLimit,
  ],
  ['errorEnd for ChecksStopped', () => afterErrorEnd(new ChecksStopped(), 'checks'), REASON.stopped],
  ['errorEnd for ContainerDropped', () => afterErrorEnd(new ContainerDropped(), 'implement'), REASON.stopped],
  [
    'errorEnd for GitRulesError',
    () => afterErrorEnd(new GitRulesError('host', 'a push'), 'implement'),
    ERROR_CODES.GIT_RULES,
  ],
  [
    'errorEnd for an image error',
    () =>
      afterErrorEnd(new SwarmloopError('no image', { code: ERROR_CODES.IMAGE_MISSING, category: 'user' }), 'implement'),
    ERROR_CODES.IMAGE_MISSING,
  ],
  [
    'checkRepeatedBlock',
    () => afterRoute(checkRepeatedBlock('10:00', 'checks', new Error('again')), 'checks'),
    REASON.checkFailed,
  ],
  [
    'refusedRoute for a limit',
    () => afterRoute({ route: refusedRoute(StartRefused.limit('over')), summary: 'over', outputs: [] }, 'implement'),
    ERROR_CODES.SPEND_LIMIT,
  ],
  ['flakyBlock', () => afterRoute(flakyBlock(OPENED, 'a test'), 'pipeline'), ERROR_CODES.TEST_FLAKY],
  [
    'blockedEnd for an unreadable log',
    () => afterRoute(blockedEnd('l', REASON.ciLogUnavailable), 'pipeline'),
    REASON.ciLogUnavailable,
  ],
  [
    'blockedEnd for the return limit',
    () => afterRoute(blockedEnd('l', REASON.loopLimit), 'pipeline'),
    REASON.loopLimit,
  ],
  [
    'blockedEnd for CI that did not run',
    () => afterRoute(blockedEnd('l', ERROR_CODES.CI_NOT_RUN), 'pipeline'),
    ERROR_CODES.CI_NOT_RUN,
  ],
  ['blockedEnd for a CI timeout', () => afterRoute(blockedEnd('l', REASON.ciTimeout), 'pipeline'), REASON.ciTimeout],
  ['closeStep with no code at a loop step', () => closeBlocked('pipeline', undefined), REASON.loopLimit],
  ['closeStep with no code at another step', () => closeBlocked('requirements', undefined), REASON.blocked],
  [
    'the automatic rebase that fails',
    async () => {
      const run = storedRun('running', 'x');
      const runs = releasing(run);
      const ctx = { opened: { run }, write: jest.fn() } as unknown as StepContext;
      const failing = { rebase: jest.fn().mockRejectedValue(new Error('conflict')) };
      const after = automaticRebase({ ctx, runs: runs as never, rebase: failing, halted: () => false });
      await after({ exitCode: 0, message: 'ok' });
      expect(run.status).toBe('blocked');
      return storedCode(run);
    },
    ERROR_CODES.REBASE_CONFLICT,
  ],
];

const SRC = join(__dirname, '..');
const FORMS = [/status: 'blocked'/, /to: 'block'/, /outcome: 'blocked'/, /blockedEnd\(/, /settle\([^)]*'blocked'/];

/** Product files that write a blocked status, each walked above or already passing its own code. */
const WRITER_FILES = [
  'agent/step-stopped.ts',
  'steps/step-error-end.ts',
  'steps/step-run.ts',
  'steps/implement/implement-improve.step.ts',
  'steps/implement/implement-pipeline-return.ts',
  'steps/implement/implement-record.ts',
  'steps/implement/implement.step.ts',
  'steps/implement/split-pass.ts',
  'steps/implement/split-route.ts',
  'steps/pipeline/ci-not-started.ts',
  'steps/pipeline/missing-pipeline.ts',
  'steps/pipeline/pipeline-infra-end.ts',
  'steps/pipeline/pipeline-rebase.ts',
  'steps/pipeline/pipeline-red.ts',
  'steps/pipeline/pipeline-result.ts',
  'steps/requirements/requirements-visit.ts',
  'steps/requirements/requirements.step.ts',
  'steps/run-rebase.ts',
  'steps/shared/spend-limit.ts',
  'steps/shared/start-refused.ts',
];

const NOT_WRITERS: Record<string, string> = {
  'steps/contract/step-contract.ts': 'declares the block route type',
  'core/pipeline-result.ts': 'settle() is the step-end input; the closeStep cases cover it',
};

function productFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'testing' ? [] : productFiles(path);
    return entry.name.endsWith('.ts') && !/\.spec(-helpers)?\.ts$/.test(entry.name) ? [path] : [];
  });
}

describe('every writer of a blocked status in steps and agent', () => {
  it('keeps a Stop note on the StepStopped message', () => {
    expect(new StepStopped().message).toBe(STOP_NOTE);
  });

  it.each(WRITERS)('stores a code: %s', async (_name, write, expected) => {
    await expect(write()).resolves.toBe(expected);
  });

  it('lists every product file that writes a blocked status', () => {
    const known = new Set([...WRITER_FILES, ...Object.keys(NOT_WRITERS)]);
    const unlisted = productFiles(SRC)
      .map((path) => relative(SRC, path))
      .filter((path) => !path.startsWith('pipeline/') && !path.startsWith('api/'))
      .filter((path) => {
        const text = readFileSync(join(SRC, path), 'utf8');
        return FORMS.some((form) => form.test(text)) && !known.has(path);
      });
    expect(unlisted).toEqual([]);
  });
});
