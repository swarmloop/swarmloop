import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { REASON, STOP_NOTE } from '../contract/run-state';
import type { RunState } from '../contract/run-state';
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
import { retryUnchangedPipeline } from './implement/implement-pipeline-return';
import { stopEnd } from './pipeline/pipeline-result';
import { routeToEnd } from './contract/route';
import { flakyBlock } from './pipeline/pipeline-red';
import type { StepResult } from './contract/step-contract';
import type { StepContext } from './base-step';
import { automaticRebase } from './pipeline/pipeline-rebase';
import { storedState, writeRunState } from '../history/run-state';

interface StoredEnd {
  state: RunState;
  code: string | undefined;
  on: string | undefined;
}

function storedEnd(run: RunEntity): StoredEnd {
  const { state, reason } = storedState(run);
  return { state, code: reason?.code, on: reason?.on };
}

/** Closes a visit the way a step does and returns the state, code and wait the run stored. */
async function closeEnd(
  step: StepName,
  outcome: 'failed' | 'stopped' | 'waiting',
  code: string | undefined,
): Promise<StoredEnd> {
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
    outcome,
    visit: repositoryVisit(),
    line: 'the end',
    exitCode: 1,
    code,
  });
  return storedEnd(run);
}

async function afterErrorEnd(error: unknown, step: StepName): Promise<StoredEnd> {
  const end = errorEnd(error, '10:00', new FakeClock(), { RECONCILE_MS: 1000 });
  if (!end) throw new Error('the error has no end');
  return closeEnd(step, end.outcome, end.code);
}

async function afterRoute(result: StepResult, step: StepName): Promise<StoredEnd> {
  const { route } = result;
  if (route.to !== 'wait' && route.to !== 'fail') throw new Error(`${route.to} is not a stop`);
  return closeEnd(step, routeToEnd(route).outcome as 'failed' | 'waiting', route.code);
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
      async (_run: RunEntity, change: { status: 'waiting'; reason?: { code: string; message: string } }) => {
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

const STOPPED: StoredEnd = { state: 'stopped', code: REASON.stopped, on: undefined };
const onPerson = (code: string): StoredEnd => ({ state: 'waiting', code, on: 'person' });
const failedWith = (code: string | undefined): StoredEnd => ({ state: 'failed', code, on: undefined });

const WRITERS: [string, () => Promise<StoredEnd>, StoredEnd][] = [
  ['errorEnd for a Stop', () => afterErrorEnd(new StepStopped(), 'implement'), STOPPED],
  ['errorEnd for a stop with a message', () => afterErrorEnd(new StepStopped([], 'why'), 'implement'), STOPPED],
  [
    'the missing-credential stop at a step fails',
    () => afterErrorEnd(new StepStopped([], 'no key', null), 'implement'),
    failedWith(ERROR_CODES.STEP_FAILED),
  ],
  ['errorEnd for ChecksStopped', () => afterErrorEnd(new ChecksStopped(), 'checks'), STOPPED],
  ['errorEnd for ContainerDropped', () => afterErrorEnd(new ContainerDropped(), 'implement'), STOPPED],
  [
    'errorEnd for GitRulesError waits on a person',
    () => afterErrorEnd(new GitRulesError('host', 'a push'), 'implement'),
    onPerson(ERROR_CODES.GIT_RULES),
  ],
  [
    'errorEnd for a low disk waits on outside',
    () => afterErrorEnd(new SwarmloopError('disk', { code: ERROR_CODES.DISK_LOW, category: 'user' }), 'implement'),
    { state: 'waiting', code: ERROR_CODES.DISK_LOW, on: 'outside' },
  ],
  [
    'errorEnd for an image error fails with its code',
    () =>
      afterErrorEnd(new SwarmloopError('no image', { code: ERROR_CODES.IMAGE_MISSING, category: 'user' }), 'implement'),
    failedWith(ERROR_CODES.IMAGE_MISSING),
  ],
  [
    'checkRepeatedBlock fails with its code',
    () => afterRoute(checkRepeatedBlock('10:00', 'checks', new Error('again')), 'checks'),
    failedWith(REASON.checkFailed),
  ],
  [
    'refusedRoute for a limit waits on a person',
    () => afterRoute({ route: refusedRoute(StartRefused.limit('over')), summary: 'over', outputs: [] }, 'implement'),
    { state: 'waiting', code: ERROR_CODES.SPEND_LIMIT, on: 'person' },
  ],
  [
    'retryUnchangedPipeline for a failure that repeats waits on a person',
    async () => {
      const outcome = await retryUnchangedPipeline(
        {
          ctx: { opened: { ...OPENED, run: { id: 1 } } },
          events: { page: async () => ({ events: [], next: null }) },
          step: 'implement',
          issues: [{ id: 'job', title: 'test' }],
          unfixed: new Set(['job']),
        } as never,
        {} as never,
      );
      if (!('stop' in outcome)) throw new Error('the step did not stop');
      expect(outcome.stop.route).toMatchObject({ to: 'wait', code: ERROR_CODES.PIPELINE_UNFIXED });
      expect(outcome.stop.summary).toContain('A person fixes it and presses Resume');
      return afterRoute(outcome.stop, 'implement');
    },
    onPerson(ERROR_CODES.PIPELINE_UNFIXED),
  ],
  ['flakyBlock', () => afterRoute(flakyBlock(OPENED, 'a test'), 'pipeline'), onPerson(ERROR_CODES.TEST_FLAKY)],
  [
    'stopEnd for an unreadable log',
    () => afterRoute(stopEnd('l', REASON.ciLogUnavailable), 'pipeline'),
    onPerson(REASON.ciLogUnavailable),
  ],
  [
    'stopEnd for the return limit',
    () => afterRoute(stopEnd('l', REASON.loopLimit), 'pipeline'),
    onPerson(REASON.loopLimit),
  ],
  [
    'stopEnd for CI that did not run',
    () => afterRoute(stopEnd('l', ERROR_CODES.CI_NOT_RUN), 'pipeline'),
    onPerson(ERROR_CODES.CI_NOT_RUN),
  ],
  [
    'stopEnd for a CI timeout',
    () => afterRoute(stopEnd('l', REASON.ciTimeout), 'pipeline'),
    onPerson(REASON.ciTimeout),
  ],
  [
    'stopEnd for a code with no row fails',
    () => afterRoute(stopEnd('l', ERROR_CODES.INPUT_MISSING), 'pipeline'),
    failedWith(ERROR_CODES.INPUT_MISSING),
  ],
  [
    'the automatic rebase that fails waits on a person',
    async () => {
      const run = storedRun('running', 'x');
      const runs = releasing(run);
      const ctx = { opened: { run }, write: jest.fn() } as unknown as StepContext;
      const failing = { rebase: jest.fn().mockRejectedValue(new Error('conflict')) };
      const after = automaticRebase({ ctx, runs: runs as never, rebase: failing, halted: () => false });
      await after({ exitCode: 0, message: 'ok' });
      return storedEnd(run);
    },
    onPerson(ERROR_CODES.REBASE_CONFLICT),
  ],
];

const SRC = join(__dirname, '..');
const FORMS = [/status: 'blocked'/, /to: 'block'/, /outcome: 'blocked'/, /blockedEnd\(/, /settle\([^)]*'blocked'/];

function productFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'testing' ? [] : productFiles(path);
    return entry.name.endsWith('.ts') && !/\.spec(-helpers)?\.ts$/.test(entry.name) ? [path] : [];
  });
}

describe('every step end in steps and agent', () => {
  it('keeps a Stop note on the StepStopped message', () => {
    expect(new StepStopped().message).toBe(STOP_NOTE);
  });

  it.each(WRITERS)('stores its state and code: %s', async (_name, write, expected) => {
    await expect(write()).resolves.toEqual(expected);
  });

  it('has no product file in steps or agent that writes a blocked status', () => {
    const writers = productFiles(SRC)
      .map((path) => relative(SRC, path))
      .filter((path) => !path.startsWith('pipeline/') && !path.startsWith('api/'))
      .filter((path) => {
        const text = readFileSync(join(SRC, path), 'utf8');
        return FORMS.some((form) => form.test(text));
      });
    expect(writers).toEqual([]);
  });
});
