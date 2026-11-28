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
import { SpendLimit } from '../steps/shared/spend-limit';
import { RunLifecycle } from './run-lifecycle';
import { RunSettler } from './run-settler';
import { SubtaskEnd } from './subtask-end';
import { RunDriver } from './run-driver';
import { RunSubtaskCommandsService } from '../api/run-subtask-commands.service';
import { RunCommandsService } from '../api/run-commands.service';
import { SUBTASK_WAIT_CODES } from '../contract/error-codes';
import { writeRunState } from '../history/run-state';

function storedCode(run: Pick<RunEntity, 'stateReason'>): string | undefined {
  return (JSON.parse(run.stateReason ?? '{}') as { code?: string }).code;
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

/** Nothing is open on a skipped run: the documents and the plan chat hold no question. */
const noDocuments = { latestDocuments: async () => [] } as never;
const noChat = {
  pendingQuestions: async () => [],
  pendingEscalations: async () => [],
  markTaken: async () => undefined,
} as never;

const WRITERS: [string, () => Promise<string | undefined>, string][] = [
  [
    'RunSettler for a workspace it cannot bring back',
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
      expect(run.status).toBe('blocked');
      return storedCode(run);
    },
    ERROR_CODES.DISK_LOW,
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
      await lifecycle.stop('KEY-1');
      expect(run.status).toBe('blocked');
      return storedCode(run);
    },
    REASON.stopped,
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
      await commands.stop('KEY-1');
      expect(run.status).toBe('blocked');
      return storedCode(run);
    },
    REASON.stopped,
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
      expect(child.status).toBe('blocked');
      return storedCode(child);
    },
    REASON.skipped,
  ],
  [
    'SubtaskEnd.close',
    async () => {
      const child = storedRun('waiting', ERROR_CODES.SUBTASK_WAITING);
      const logger = { warn: jest.fn() } as never;
      const port = { stop: jest.fn(), closeMergeRequests: jest.fn() };
      const end = new SubtaskEnd(releasing(child) as never, noDocuments, noChat, port, logger);
      await end.close({} as RunEntity, child, 'skipped by its epic: x');
      expect(child.status).toBe('blocked');
      return storedCode(child);
    },
    REASON.skipped,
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
      expect(run.status).toBe('blocked');
      return storedCode(run);
    },
    step === 'checks' ? REASON.loopLimit : REASON.blocked,
  ]),
  [
    'closeStopped',
    async () => {
      const run = { id: 1, key: 'K-1', status: 'running', currentStep: 'implement' } as RunEntity;
      await closeStopped({ finalize: jest.fn().mockResolvedValue(null) } as never, new FakeClock(), run);
      expect(run.status).toBe('blocked');
      return storedCode(run);
    },
    REASON.stopped,
  ],
  [
    'RunGuards.block',
    async () => {
      const release = jest.fn();
      const guards = new RunGuards(
        null as never,
        null as never,
        new SpendLimit({ release } as never, null as never, null as never, null as never),
        null as never,
        null as never,
      );
      await guards.block({} as RunEntity, 'implement', ERROR_CODES.SPEND_LIMIT, 'over');
      const change = release.mock.calls[0]?.[1] as { status: string; reason: { code: string } };
      expect(change.status).toBe('blocked');
      return change.reason.code;
    },
    ERROR_CODES.SPEND_LIMIT,
  ],
];

const SRC = join(__dirname, '..');
const FORMS = [/status: 'blocked'/, /to: 'block'/, /outcome: 'blocked'/, /blockedEnd\(/, /settle\([^)]*'blocked'/];

/** Product files that write a blocked status, each walked above or already passing its own code. */
const WRITER_FILES = [
  'pipeline/run-driver.ts',
  'pipeline/run-guards.ts',
  'pipeline/run-lifecycle.ts',
  'pipeline/run-settler.ts',
  'pipeline/stop-close.ts',
  'pipeline/skip-run.ts',
  'api/run-commands.service.ts',
  'api/run-subtask-commands.service.ts',
];

const NOT_WRITERS: Record<string, string> = {
  'api/run-rebase.service.ts': "returns { status: 'blocked' } as a response, it stores nothing",
};

function productFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'testing' ? [] : productFiles(path);
    return entry.name.endsWith('.ts') && !/\.spec(-helpers)?\.ts$/.test(entry.name) ? [path] : [];
  });
}

describe('every writer of a blocked status in pipeline and api', () => {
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
      .filter((path) => path.startsWith('pipeline/') || path.startsWith('api/'))
      .filter((path) => {
        const text = readFileSync(join(SRC, path), 'utf8');
        return FORMS.some((form) => form.test(text)) && !known.has(path);
      });
    expect(unlisted).toEqual([]);
  });
});
