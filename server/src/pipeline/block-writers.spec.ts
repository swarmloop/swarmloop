import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { REASON, STOP_NOTE } from '../contract/run-state';
import { ERROR_CODES } from '../contract/error-codes';
import { FakeClock } from '../core/fake-clock.spec-helpers';
import { SwarmloopError } from '../core/swarmloop-error';
import { StepStopped } from '../agent/step-stopped';
import type { RunEntity } from '../history/entities';
import { closeStopped } from './stop-close';
import { RunGuards } from './run-guards';
import { RunLifecycle } from './run-lifecycle';
import { RunSettler } from './run-settler';
import { SubtaskEnd } from './subtask-end';
import { RunDriver } from './run-driver';
import { RunSubtaskCommandsService } from '../api/run-subtask-commands.service';
import { RunCommandsService } from '../api/run-commands.service';
import { SUBTASK_WAIT_CODES } from '../contract/error-codes';
import { storedState, writeRunState } from '../history/run-state';
import { stoppedWords } from '../contract/state-words';

/** The end a run was stored with: its status, the code of its reason and who stopped it. */
function storedEnd(run: Pick<RunEntity, 'status' | 'stateReason'>): string {
  const reason = JSON.parse(run.stateReason ?? '{}') as { code?: string; by?: string };
  return `${run.status}:${reason.code}:${reason.by ?? ''}`;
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
      async (_run: RunEntity, change: { status: string; reason?: { code: string; message: string } }) => {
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

/** Nothing is open on a skipped run: the documents and the plan chat hold no question. */
const noDocuments = { latestDocuments: async () => [] } as never;
const noChat = {
  pendingQuestions: async () => [],
  pendingEscalations: async () => [],
  markTaken: async () => undefined,
} as never;

const WRITERS: [string, () => Promise<string | undefined>, string][] = [
  [
    'RunSettler for a workspace it cannot bring back waits by its code',
    async () => {
      const run = storedRun('failed', 'x');
      run.generation = 1;
      const runs = releasing(run);
      const journal = JSON.stringify({ repo: { checkpoint: 'applying', generation: 1, path: '/none' } });
      const disk = new SwarmloopError('disk low', { code: ERROR_CODES.DISK_LOW, category: 'user' });
      const nothing = null as never;
      const settler = new RunSettler(
        runs as never,
        { latestBody: jest.fn().mockResolvedValue(journal) } as never,
        nothing,
        nothing,
        nothing,
        nothing,
        nothing,
        nothing,
        nothing,
        { ensure: jest.fn().mockRejectedValue(disk) } as never,
        nothing,
        nothing,
        nothing,
        nothing,
        { pending: jest.fn().mockResolvedValue([]) } as never,
      );
      await settler.settleRebase(run);
      return storedEnd(run);
    },
    `waiting:${ERROR_CODES.DISK_LOW}:`,
  ],
  [
    'RunLifecycle.stop of a run that waits for an outage',
    async () => {
      const run = storedRun('waiting', ERROR_CODES.HOST_UNAVAILABLE);
      const runs = releasing(run);
      const nothing = null as never;
      const lifecycle = new RunLifecycle(
        runs as never,
        nothing,
        nothing,
        nothing,
        nothing,
        { halted: () => false } as never,
        nothing,
        nothing,
        nothing,
        nothing,
        nothing,
        nothing,
        nothing,
      );
      await lifecycle.stop('KEY-1', 'octocat');
      expect(storedState(run).reason?.message).toBe(stoppedWords('octocat'));
      return storedEnd(run);
    },
    `stopped:${REASON.stopped}:octocat`,
  ],
  [
    'RunCommandsService.stop of a parent that waits between passes',
    async () => {
      const run = storedRun('waiting', SUBTASK_WAIT_CODES[0]);
      run.split = true;
      const runs = releasing(run);
      const nothing = null as never;
      const commands = new RunCommandsService(
        runs as never,
        nothing,
        { stop: jest.fn().mockResolvedValue({ exitCode: 0, message: 'stopped' }) } as never,
        nothing,
        nothing,
        nothing,
        nothing,
        nothing,
        nothing,
        { stopAll: jest.fn() } as never,
        nothing,
        nothing,
      );
      await commands.stop('KEY-1', 'octocat');
      return storedEnd(run);
    },
    `stopped:${REASON.stopped}:octocat`,
  ],
  [
    'RunSubtaskCommandsService.skipTask for a running task',
    async () => {
      const parent = storedRun('waiting', ERROR_CODES.SUBTASKS_RUNNING);
      const child = storedRun('waiting', ERROR_CODES.SUBTASKS_RUNNING);
      const task = {
        id: 'a',
        title: 'a',
        description: '',
        depends: [],
        files: ['a.ts'],
        proof: 'p',
        status: 'running',
      };
      const runs = { ...releasing(child), held: () => false, findSubtask: async () => child };
      const nothing = null as never;
      const subtasks = { stop: jest.fn(), closeMergeRequests: jest.fn(), passDue: () => false };
      const documents = {
        latestBody: async () => `${JSON.stringify([task])}\n`,
        putDocument: jest.fn(),
        latestDocuments: async () => [],
      };
      const commands = new RunSubtaskCommandsService(
        runs as never,
        documents as never,
        nothing,
        nothing,
        subtasks as never,
        nothing,
        noChat,
      );
      await commands.skipTask(parent.key, 'a');
      return storedEnd(child);
    },
    `done:${REASON.skipped}:`,
  ],
  [
    'SubtaskEnd.close',
    async () => {
      const child = storedRun('waiting', ERROR_CODES.SUBTASK_WAITING);
      const logger = { warn: jest.fn() } as never;
      const port = { stop: jest.fn(), closeMergeRequests: jest.fn() };
      const end = new SubtaskEnd(releasing(child) as never, noDocuments, noChat, port, logger);
      await end.close({} as RunEntity, child, 'skipped by its epic: x');
      return storedEnd(child);
    },
    `done:${REASON.skipped}:`,
  ],
  ...(['done', 'checks'] as const).map((step): [string, () => Promise<string | undefined>, string] => [
    `RunDriver.execute of the step ${step} that has no service`,
    async () => {
      const run = storedRun('waiting', 'x', step);
      const nothing = null as never;
      const driver = new RunDriver(
        { ...releasing(run), begin: async () => run } as never,
        nothing,
        { get: () => undefined } as never,
        nothing,
        nothing,
        nothing,
        new FakeClock(),
        { flush: jest.fn() } as never,
        nothing,
        nothing,
        nothing,
      );
      await driver.execute(step, run.key, {});
      return storedEnd(run);
    },
    step === 'checks' ? `waiting:${REASON.loopLimit}:` : `failed:${ERROR_CODES.STEP_FAILED}:`,
  ]),
  [
    'closeStopped',
    async () => {
      const run = { id: 1, key: 'K-1', status: 'running', currentStep: 'implement' } as RunEntity;
      await closeStopped({ finalize: jest.fn().mockResolvedValue(null) } as never, new FakeClock(), run, 'octocat');
      expect(storedState(run).reason?.message).toBe(stoppedWords('octocat'));
      return storedEnd(run);
    },
    `stopped:${REASON.stopped}:octocat`,
  ],
  [
    'RunGuards.block',
    async () => {
      const run = storedRun('running', 'x');
      const guards = new RunGuards(releasing(run) as never, null as never, null as never, null as never, null as never);
      await guards.block(run, 'implement', ERROR_CODES.SPEND_LIMIT, 'over');
      return storedEnd(run);
    },
    `waiting:${ERROR_CODES.SPEND_LIMIT}:`,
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

describe('the stored ends in pipeline and api', () => {
  it('keeps a Stop note on the StepStopped message', () => {
    expect(new StepStopped().message).toBe(STOP_NOTE);
  });

  it.each(WRITERS)('stores its end: %s', async (_name, write, expected) => {
    await expect(write()).resolves.toBe(expected);
  });

  it('has no product file that writes a blocked status', () => {
    const writers = productFiles(SRC)
      .map((path) => relative(SRC, path))
      .filter((path) => path.startsWith('pipeline/') || path.startsWith('api/'))
      .filter((path) => {
        const text = readFileSync(join(SRC, path), 'utf8');
        return FORMS.some((form) => form.test(text));
      });
    expect(writers).toEqual([]);
  });
});
