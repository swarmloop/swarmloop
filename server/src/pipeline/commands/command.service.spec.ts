import 'reflect-metadata';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { ConflictException, Logger, UnprocessableEntityException } from '@nestjs/common';
import { getRepositoryToken } from '@nestjs/typeorm';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { Repository } from 'typeorm';
import { CommandRepository } from '../../history/commands/command.repository';
import { refusedAsBusy, runBusy } from '../../history/commands/run-busy';
import { CommandEntity } from '../../history/entities';
import { DocumentRepository } from '../../history/documents/document.repository';
import { LiveHub } from '../../live/live.hub';
import { RunRepository } from '../../history/runs/run.repository';
import { REASON } from '../../contract/states/run-state';
import { writeRunState } from '../../history/run-state';
import { save } from '../../testing/runs.spec-helpers';
import { seededBoot } from '../../api/runs-boot.spec-helpers';
import { CommandService } from './command.service';
import { backgroundWork } from '../../core/runtime/background-work';
import { RunStop } from '../../agent/run/stop';
import { PersonalCredentials } from '../../auth/tokens/personal-credentials.service';
import { missingCredential } from '../../config/agents/agents';
import type { StoredAgents } from '../../contract/api';
import { HostUnavailable } from '../../core/errors/swarmloop-error';
import { runtimeFor } from '../../integrations/agent-runtime/agent-runtime.registry';
import { FAKE_MODEL_KEY } from '../../testing/env.spec-helpers';
import { fakeConnection } from '../../testing/fakes/fake-connection';

/** The commands the test started end before the app closes, so none queries a closed database. */
async function closed(testApp: Awaited<ReturnType<typeof app>>): Promise<void> {
  await backgroundWork.settled();
  await testApp.close();
}

async function app(name: string, env: Record<string, string> = {}) {
  return seededBoot(await mkdtemp(join(tmpdir(), `swarmloop-command-${name}-`)), undefined, undefined, env);
}

const started = { key: 'proj-1', status: 'started' };

/**
 * Makes the next submit read its command as accepted, as a replayed call does with a copy from before the run ended.
 * Its schedule is refused by start(), and its first read waits for that refusal, so the refusal lands while the call's
 * waiter is registered and its read is still pending. `refusalRead` makes the refusal's own read fail.
 */
function replayFromBeforeTheRun(repository: CommandRepository, refusalRead?: Error): void {
  const accept = repository.accept.bind(repository);
  jest.spyOn(repository, 'accept').mockImplementationOnce(async (input) => {
    const accepted = await accept(input);
    return { ...accepted, command: { ...accepted.command, state: 'accepted' } };
  });
  const start = repository.start.bind(repository);
  let refused!: () => void;
  const refusedDone = new Promise<void>((resolve) => (refused = resolve));
  jest.spyOn(repository, 'start').mockImplementationOnce(async (id) => {
    const taken = await start(id);
    refused();
    return taken;
  });
  const find = repository.find.bind(repository);
  const firstRead = jest.spyOn(repository, 'find').mockImplementationOnce(async (id) => {
    await refusedDone;
    return find(id);
  });
  if (refusalRead) firstRead.mockRejectedValueOnce(refusalRead);
}

describe('CommandService', () => {
  it('finds the newest command of a run by the start of its idempotency key, whatever characters the key holds', async () => {
    const testApp = await app('prefix');
    try {
      const run = await save(testApp.get(RunRepository), 'proj-1', 'implement', 'waiting');
      const commands = testApp.get(CommandService);
      commands.register('resume', async () => started);
      for (const idempotencyKey of ['epic-main-my_repo@100%-a', 'epic-main-myXrepo@100%-b']) {
        await commands.submit('resume', 'proj-1', {}, { idempotencyKey });
      }

      const found = await commands.latestByKeyPrefix(run.id, 'epic-main-my_repo@100%');

      expect(found?.idempotencyKey).toBe('epic-main-my_repo@100%-a');
      expect(await commands.latestByKeyPrefix(run.id, 'epic-main-other')).toBeNull();
    } finally {
      await closed(testApp);
    }
  });

  it('a command scheduled after the service has closed is refused and logged, and nothing is left unhandled', async () => {
    const testApp = await app('closed-schedule');
    const warned = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      await save(testApp.get(RunRepository), 'proj-1', 'implement', 'waiting');
      const commands = testApp.get(CommandService);
      const handler = jest.fn().mockResolvedValue(started);
      commands.register('resume', handler);
      await commands.onModuleDestroy();

      const { command } = await commands.accept('resume', 'proj-1', {});
      await backgroundWork.settled();

      expect(handler).not.toHaveBeenCalled();
      expect(command.state).toBe('accepted');
      expect(warned).toHaveBeenCalledWith('resume of proj-1 did not run: CommandService is closed');
    } finally {
      warned.mockRestore();
      await closed(testApp);
    }
  });

  it('a command submitted after the service has closed ends its caller with the refusal instead of waiting forever', async () => {
    const testApp = await app('closed-submit');
    const warned = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      await save(testApp.get(RunRepository), 'proj-1', 'implement', 'waiting');
      const commands = testApp.get(CommandService);
      const handler = jest.fn().mockResolvedValue(started);
      commands.register('resume', handler);
      await commands.onModuleDestroy();

      await expect(commands.submit('resume', 'proj-1', {})).rejects.toThrow('CommandService is closed');
      expect(handler).not.toHaveBeenCalled();
    } finally {
      warned.mockRestore();
      await closed(testApp);
    }
  });

  it('gives one command for two Resume calls with one idempotency key', async () => {
    const testApp = await app('idem');
    try {
      await save(testApp.get(RunRepository), 'proj-1', 'implement', 'waiting');
      const commands = testApp.get(CommandService);
      const ran: unknown[][] = [];
      commands.register('resume', async (...call) => {
        ran.push(call);
        return started;
      });
      const options = { idempotencyKey: 'once' };

      const [first, second] = await Promise.all([
        commands.submit('resume', 'proj-1', { prompt: 'go' }, options),
        commands.submit('resume', 'proj-1', { prompt: 'go' }, options),
      ]);
      const again = await commands.submit('resume', 'proj-1', { prompt: 'go' }, options);

      expect(ran).toHaveLength(1);
      expect(second.receipt.commandId).toBe(first.receipt.commandId);
      expect(again.receipt.commandId).toBe(first.receipt.commandId);
      expect(again.value).toEqual(started);
      const stored = testApp.get<Repository<CommandEntity>>(getRepositoryToken(CommandEntity));
      expect(await stored.count()).toBe(1);
    } finally {
      await closed(testApp);
    }
  });

  it('replays the stored outcome to a call that read its command before the run ended', async () => {
    const testApp = await app('stale');
    try {
      await save(testApp.get(RunRepository), 'proj-1', 'implement', 'waiting');
      const commands = testApp.get(CommandService);
      const ran: unknown[][] = [];
      commands.register('resume', async (...call) => {
        ran.push(call);
        return started;
      });
      const options = { idempotencyKey: 'once' };
      const first = await commands.submit('resume', 'proj-1', { prompt: 'go' }, options);

      replayFromBeforeTheRun(testApp.get(CommandRepository));
      try {
        const again = await commands.submit('resume', 'proj-1', { prompt: 'go' }, options);

        expect(ran).toHaveLength(1);
        expect(again.receipt.commandId).toBe(first.receipt.commandId);
        expect(again.value).toEqual(started);
        const stored = testApp.get<Repository<CommandEntity>>(getRepositoryToken(CommandEntity));
        expect(await stored.count()).toBe(1);
      } finally {
        jest.restoreAllMocks();
      }
    } finally {
      await closed(testApp);
    }
  });

  it('fails a replayed call with the error of its refused start read, and writes nothing to the command', async () => {
    const testApp = await app('stale-read');
    try {
      await save(testApp.get(RunRepository), 'proj-1', 'implement', 'waiting');
      const commands = testApp.get(CommandService);
      const ran: unknown[][] = [];
      commands.register('resume', async (...call) => {
        ran.push(call);
        return started;
      });
      const options = { idempotencyKey: 'once' };
      const first = await commands.submit('resume', 'proj-1', { prompt: 'go' }, options);

      const repository = testApp.get(CommandRepository);
      const readError = new Error('read lost');
      replayFromBeforeTheRun(repository, readError);
      try {
        await expect(commands.submit('resume', 'proj-1', { prompt: 'go' }, options)).rejects.toBe(readError);
      } finally {
        jest.restoreAllMocks();
      }

      expect(ran).toHaveLength(1);
      expect((await repository.find(first.receipt.commandId))?.state).toBe('succeeded');
    } finally {
      await closed(testApp);
    }
  });

  it('tells the hub nothing when a command of a run ends', async () => {
    const testApp = await app('run-ended');
    try {
      await save(testApp.get(RunRepository), 'proj-1', 'implement', 'waiting');
      const commands = testApp.get(CommandService);
      const ended: unknown[] = [];
      testApp.get(LiveHub).onCommandEnded((entry) => ended.push(entry));
      commands.register('resume', async () => started);

      await commands.submit('resume', 'proj-1', {}, { idempotencyKey: 'quiet' });
      await backgroundWork.settled();

      expect(ended).toEqual([]);
    } finally {
      await closed(testApp);
    }
  });

  it.each([
    [
      'a code host outage stores its message, code and retryAt',
      new HostUnavailable('GitLab', 'timeout', '2026-11-26T10:00:00.000Z'),
    ],
    ['any other failure stores only its message', new Error('boom')],
  ])('a failed command: %s', async (_name, error) => {
    const testApp = await app('failed-store');
    try {
      await save(testApp.get(RunRepository), 'proj-1', 'implement', 'waiting');
      const commands = testApp.get(CommandService);
      commands.register('resume', jest.fn().mockRejectedValue(error));
      const submitted = commands.submit('resume', 'proj-1', {}, { idempotencyKey: 'failing' });
      await expect(submitted).rejects.toBe(error);
      await backgroundWork.settled();
      const stored = await testApp
        .get(CommandRepository)
        .latestByKeyPrefix((await testApp.get(RunRepository).findRun('proj-1'))?.id as number, 'failing');
      const expected = error instanceof HostUnavailable ? { code: error.code, retryAt: error.retryAt } : {};
      expect(JSON.parse(stored?.result ?? 'null')).toEqual({ error: { message: error.message, ...expected } });
    } finally {
      await closed(testApp);
    }
  });

  it('frees the idempotency key of a command refused as busy, so the same event sent again runs', async () => {
    const testApp = await app('busy-released');
    try {
      await save(testApp.get(RunRepository), 'proj-1', 'implement', 'waiting');
      const commands = testApp.get(CommandService);
      const handler = jest.fn().mockRejectedValueOnce(runBusy('proj-1')).mockResolvedValue(started);
      commands.register('resume', handler);
      const options = { idempotencyKey: 'once' };

      const refused = commands.submit('resume', 'proj-1', {}, options);
      await expect(refused).rejects.toMatchObject({ response: { code: 'RUN_BUSY' } });
      const again = await commands.submit('resume', 'proj-1', {}, options);

      expect(handler).toHaveBeenCalledTimes(2);
      expect(again.value).toEqual(started);
    } finally {
      await closed(testApp);
    }
  });

  it('keeps the code of a refusal as busy when the stored outcome is read after the fact', async () => {
    const testApp = await app('busy-stored');
    try {
      await save(testApp.get(RunRepository), 'proj-1', 'implement', 'waiting');
      const commands = testApp.get(CommandService);
      commands.register('resume', jest.fn().mockRejectedValue(runBusy('proj-1')));
      const { command } = await commands.accept('resume', 'proj-1', {});
      await backgroundWork.settled();

      const read = await commands.outcome(command).catch((error: unknown) => error);

      expect(refusedAsBusy(read)).toBe(true);
      expect(read).toMatchObject({ response: { message: 'proj-1 is already running' } });
    } finally {
      await closed(testApp);
    }
  });

  it('replays the failure of any other error for its idempotency key without running the handler again', async () => {
    const testApp = await app('failed-replayed');
    try {
      await save(testApp.get(RunRepository), 'proj-1', 'implement', 'waiting');
      const commands = testApp.get(CommandService);
      const handler = jest.fn().mockRejectedValue(new Error('boom'));
      commands.register('resume', handler);
      const options = { idempotencyKey: 'once' };

      await expect(commands.submit('resume', 'proj-1', {}, options)).rejects.toThrow('boom');
      await expect(commands.submit('resume', 'proj-1', {}, options)).rejects.toThrow('boom');

      expect(handler).toHaveBeenCalledTimes(1);
    } finally {
      await closed(testApp);
    }
  });

  it('answers 422 for the same key with another payload', async () => {
    const testApp = await app('payload');
    try {
      await save(testApp.get(RunRepository), 'proj-1', 'implement', 'waiting');
      const commands = testApp.get(CommandService);
      commands.register('resume', jest.fn().mockResolvedValue(started));
      await commands.submit('resume', 'proj-1', { prompt: 'go' }, { idempotencyKey: 'once' });

      const refused = commands.submit('resume', 'proj-1', { prompt: 'another' }, { idempotencyKey: 'once' });

      await expect(refused).rejects.toBeInstanceOf(UnprocessableEntityException);
      await expect(refused).rejects.toMatchObject({ status: 422 });
    } finally {
      await closed(testApp);
    }
  });

  it('refuses a start while a writer holds the run, with the code and the state', async () => {
    const testApp = await app('busy');
    try {
      const runs = testApp.get(RunRepository);
      await save(runs, 'proj-1', 'implement', 'waiting');
      await runs.claim('proj-1', 'implement');
      const commands = testApp.get(CommandService);
      commands.register('resume', jest.fn());

      const refused = commands.submit('resume', 'proj-1', {});

      await expect(refused).rejects.toBeInstanceOf(ConflictException);
      await expect(refused).rejects.toMatchObject({
        response: { code: 'RUN_BUSY', state: 'working', message: 'proj-1 is already running' },
      });
    } finally {
      await closed(testApp);
    }
  });

  it('refuses a rebase while a writer holds the run, with the code and the state', async () => {
    const testApp = await app('busy-rebase');
    try {
      const runs = testApp.get(RunRepository);
      await save(runs, 'proj-1', 'implement', 'waiting');
      await runs.claim('proj-1', 'implement');
      const commands = testApp.get(CommandService);
      const handler = jest.fn();
      commands.register('rebase', handler);

      const refused = commands.submit('rebase', 'proj-1', {});

      await expect(refused).rejects.toMatchObject({
        response: { code: 'RUN_BUSY', state: 'working', message: 'proj-1 is already running' },
      });
      expect(handler).not.toHaveBeenCalled();
    } finally {
      await closed(testApp);
    }
  });

  it('refuses a command that expects another revision, with the code and the state', async () => {
    const testApp = await app('revision');
    try {
      const run = await save(testApp.get(RunRepository), 'proj-1', 'implement', 'waiting');
      const commands = testApp.get(CommandService);
      commands.register('resume', jest.fn().mockResolvedValue(started));

      const refused = commands.submit('resume', 'proj-1', {}, { expectedRevision: run.revision + 5 });

      await expect(refused).rejects.toMatchObject({
        status: 409,
        response: { code: 'REVISION_CONFLICT', state: 'waiting' },
      });
      const accepted = await commands.submit('resume', 'proj-1', {}, { expectedRevision: run.revision });
      expect(accepted.receipt.revision).toBeGreaterThan(run.revision);
    } finally {
      await closed(testApp);
    }
  });

  it('refuses Resume on a block whose reason allows only Replay, and accepts it for a repeated check', async () => {
    const testApp = await app('blocked');
    try {
      const runs = testApp.get(RunRepository);
      const commands = testApp.get(CommandService);
      commands.register('resume', jest.fn().mockResolvedValue(started));
      const conflict = await save(runs, 'proj-1', 'prepare', 'blocked');
      writeRunState(conflict, {
        status: 'waiting',
        reason: { code: 'REBASE_CONFLICT', message: 'the rebase stopped at a conflict' },
      });
      await storeRun(runs, conflict);

      await expect(commands.submit('resume', 'proj-1', {})).rejects.toMatchObject({
        status: 409,
        response: { message: 'run is blocked' },
      });

      const run = await save(runs, 'proj-2', 'implement-improve', 'blocked');
      writeRunState(run, {
        status: 'failed',
        reason: { code: REASON.checkFailed, message: 'a required check failed again' },
      });
      await storeRun(runs, run);
      await testApp
        .get(DocumentRepository)
        .putDocument(run, 'error', 'repo: npm test failed again on unchanged files after a relaunch\n');
      const resumed = await commands.submit('resume', 'proj-2', {});
      expect(resumed.value).toEqual(started);
    } finally {
      await closed(testApp);
    }
  });

  it('refuses Replay on a planned run and accepts it on a run that waits for another reason', async () => {
    const testApp = await app('planned');
    try {
      const runs = testApp.get(RunRepository);
      const commands = testApp.get(CommandService);
      commands.register('replay', jest.fn().mockResolvedValue(started));
      const planned = await save(runs, 'proj-1', 'requirements', 'blocked');
      writeRunState(planned, {
        status: 'waiting',
        reason: { code: REASON.notStarted, message: 'the owner starts it', on: 'backlog' },
      });
      await storeRun(runs, planned);
      await expect(commands.submit('replay', 'proj-1', {})).rejects.toMatchObject({ status: 409 });

      const waiting = await save(runs, 'proj-2', 'implement', 'blocked');
      writeRunState(waiting, {
        status: 'waiting',
        reason: { code: REASON.checkFailed, message: 'a required check failed' },
      });
      await storeRun(runs, waiting);
      expect((await commands.submit('replay', 'proj-2', {})).value).toEqual(started);
    } finally {
      await closed(testApp);
    }
  });

  it('accepts Resume of a REBASE_CONFLICT block parked for implement and refuses a recreated worktree', async () => {
    const testApp = await app('parked');
    try {
      const runs = testApp.get(RunRepository);
      const documents = testApp.get(DocumentRepository);
      const commands = testApp.get(CommandService);
      commands.register('resume', jest.fn().mockResolvedValue(started));
      const block = async (key: string, marker: string | null, checkpoint: string) => {
        const run = await save(runs, key, 'implement', 'blocked');
        writeRunState(run, {
          status: 'waiting',
          reason: { code: 'REBASE_CONFLICT', message: 'app conflicts with main' },
        });
        await storeRun(runs, run);
        if (marker) await documents.putDocument(run, 'rebase_conflict', marker);
        const entry = { app: { path: '/w', branch: 'b', checkpoint, generation: run.generation } };
        await documents.putDocument(run, 'rebase_journal', JSON.stringify(entry));
      };
      await block('proj-1', 'pending-implement\n', 'conflict');
      await block('proj-2', null, 'applying');

      expect((await commands.submit('resume', 'proj-1', {})).value).toEqual(started);
      await expect(commands.submit('resume', 'proj-2', {})).rejects.toMatchObject({
        status: 409,
        response: { message: 'run is blocked' },
      });
    } finally {
      await closed(testApp);
    }
  });

  it('runs a command that was accepted before a crash once after a restart on the same database', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-command-crash-'));
    const first = await seededBoot(root);
    let acceptedId = '';
    try {
      await save(first.get(RunRepository), 'proj-1', 'implement', 'waiting');
      const accepted = await first
        .get(CommandRepository)
        .accept({ type: 'resume', key: 'proj-1', payload: { prompt: 'go' }, admit: () => undefined });
      acceptedId = accepted.command.id;
    } finally {
      await first.close();
    }
    const second = await seededBoot(root);
    try {
      const commands = second.get(CommandService);
      const ran: unknown[][] = [];
      commands.register('resume', async (...call) => {
        ran.push(call);
        return started;
      });

      await commands.recover();
      await backgroundWork.settled();
      await commands.recover();
      await backgroundWork.settled();

      expect(ran).toEqual([['proj-1', { prompt: 'go' }, { commandId: acceptedId, actor: null }]]);
      expect((await second.get(CommandRepository).find(acceptedId))?.state).toBe('succeeded');
    } finally {
      await second.close();
    }
  });

  it('marks a command that was executing at a crash failed with server restarted', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-command-lost-'));
    const first = await seededBoot(root);
    let lostId = '';
    try {
      await save(first.get(RunRepository), 'proj-1', 'implement', 'waiting');
      const repository = first.get(CommandRepository);
      const accepted = await repository.accept({ type: 'resume', key: 'proj-1', payload: {}, admit: () => undefined });
      lostId = accepted.command.id;
      await repository.start(lostId);
    } finally {
      await first.close();
    }
    const second = await seededBoot(root);
    try {
      const commands = second.get(CommandService);
      const handler = jest.fn();
      commands.register('resume', handler);

      await commands.recover();
      await backgroundWork.settled();

      const stored = await second.get(CommandRepository).find(lostId);
      expect(stored?.state).toBe('failed');
      expect(stored?.result).toContain('server restarted');
      expect(handler).not.toHaveBeenCalled();
    } finally {
      await second.close();
    }
  });

  it('runs again a Rebase that was executing at a crash, since a rebase can be repeated', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-command-rebase-'));
    const first = await seededBoot(root);
    let rebaseId = '';
    try {
      await save(first.get(RunRepository), 'proj-1', 'implement', 'waiting');
      const repository = first.get(CommandRepository);
      const accepted = await repository.accept({ type: 'rebase', key: 'proj-1', payload: {}, admit: () => undefined });
      rebaseId = accepted.command.id;
      await repository.start(rebaseId);
    } finally {
      await first.close();
    }
    const second = await seededBoot(root);
    try {
      const commands = second.get(CommandService);
      const ran: string[] = [];
      commands.register('rebase', (key: string) => {
        ran.push(key);
        return Promise.resolve({ key, status: 'started' });
      });

      await commands.recover();
      await backgroundWork.settled();

      expect(ran).toEqual(['proj-1']);
      expect((await second.get(CommandRepository).find(rebaseId))?.state).toBe('succeeded');
    } finally {
      await second.close();
    }
  });

  it('ends a stored accepted command of a type that has no handler failed with its reason', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-command-removed-'));
    const first = await seededBoot(root);
    let removedId = '';
    try {
      await save(first.get(RunRepository), 'proj-1', 'implement', 'waiting');
      const accepted = await first
        .get(CommandRepository)
        .accept({ type: 'chat' as never, key: 'proj-1', payload: {}, admit: () => undefined });
      removedId = accepted.command.id;
    } finally {
      await first.close();
    }
    const second = await seededBoot(root);
    try {
      const commands = second.get(CommandService);

      await commands.recover();
      await backgroundWork.settled();

      const stored = await second.get(CommandRepository).find(removedId);
      expect(stored?.state).toBe('failed');
      expect(stored?.result).toContain('chat has no handler');
    } finally {
      await second.close();
    }
  });

  it('keeps a Stop that was executing at a crash: the run is halted and the Stop runs again', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-command-stop-'));
    const first = await seededBoot(root);
    let stopId = '';
    try {
      await save(first.get(RunRepository), 'proj-1', 'implement', 'running');
      const repository = first.get(CommandRepository);
      stopId = (await repository.accept({ type: 'stop', key: 'proj-1', payload: {}, admit: () => undefined })).command
        .id;
      await repository.start(stopId);
    } finally {
      await first.close();
    }
    const second = await seededBoot(root);
    try {
      const commands = second.get(CommandService);
      const ran: unknown[][] = [];
      commands.register('stop', async (...call) => {
        ran.push(call);
        return { key: 'proj-1', status: 'stopped' };
      });

      await commands.recover();
      expect(second.get(RunStop).halted('proj-1')).toBe(true);
      await backgroundWork.settled();

      expect(ran).toHaveLength(1);
      expect((await second.get(CommandRepository).find(stopId))?.state).toBe('succeeded');
    } finally {
      await second.close();
    }
  });

  it('creates the run of a start command in the same transaction and says so to the handler', async () => {
    const testApp = await app('create', FAKE_MODEL_KEY);
    try {
      const commands = testApp.get(CommandService);
      const handler = jest.fn().mockResolvedValue(started);
      commands.register('start', handler);

      const result = await commands.submit('start', 'proj-1', { key: 'proj-1' }, { create: { targetPath: null } });

      expect(handler).toHaveBeenCalledWith('proj-1', { key: 'proj-1', created: true }, expect.any(Object));
      expect((await testApp.get(RunRepository).findRun('proj-1'))?.revision).toBe(result.receipt.revision);
      expect(result.receipt.revision).toBe(1);
    } finally {
      await closed(testApp);
    }
  });

  it('stores the person of a submit and null for a submit without one', async () => {
    const testApp = await app('actor');
    try {
      await save(testApp.get(RunRepository), 'proj-1', 'implement', 'waiting');
      const commands = testApp.get(CommandService);
      commands.register('answer', async () => started);
      const byPerson = await commands.submit('answer', 'proj-1', { answers: [] }, { actor: 'ann' });
      const byPlanner = await commands.submit('answer', 'proj-1', { answers: [] });
      expect((await testApp.get(CommandRepository).find(byPerson.receipt.commandId))?.actor).toBe('ann');
      expect((await testApp.get(CommandRepository).find(byPlanner.receipt.commandId))?.actor).toBeNull();
    } finally {
      await closed(testApp);
    }
  });

  it('supersedes the commands waiting for a run when a Stop is accepted', async () => {
    const testApp = await app('stop');
    try {
      await save(testApp.get(RunRepository), 'proj-1', 'implement', 'waiting');
      const repository = testApp.get(CommandRepository);
      const waiting = await repository.accept({ type: 'resume', key: 'proj-1', payload: {}, admit: () => undefined });

      await repository.accept({ type: 'stop', key: 'proj-1', payload: {}, admit: () => undefined });

      expect((await repository.find(waiting.command.id))?.state).toBe('superseded');
    } finally {
      await closed(testApp);
    }
  });

  describe('the order of the commands of one run', () => {
    function gate() {
      let open: () => void = () => undefined;
      const opened = new Promise<void>((resolve) => (open = resolve));
      return { open, opened };
    }

    it('starts a command only after the earlier command of the same run ended', async () => {
      const testApp = await app('order');
      try {
        const run = await save(testApp.get(RunRepository), 'proj-1', 'implement', 'waiting');
        const commands = testApp.get(CommandService);
        const events: string[] = [];
        let heldWhileSecondWaits: string[] = [];
        commands.register('resume', async (key, payload) => {
          events.push(`start ${String(payload.n)}`);
          if (payload.n === 1) {
            await commands.accept('resume', key, { n: 2 }, { idempotencyKey: 'two' });
            for (let round = 0; round < 5; round += 1) await commands.listForRun(run.id);
            heldWhileSecondWaits = [...events];
          }
          events.push(`end ${String(payload.n)}`);
          return started;
        });

        await commands.submit('resume', 'proj-1', { n: 1 }, { idempotencyKey: 'one' });
        await backgroundWork.settled();

        expect(heldWhileSecondWaits).toEqual(['start 1']);
        expect(events).toEqual(['start 1', 'end 1', 'start 2', 'end 2']);
      } finally {
        await closed(testApp);
      }
    });

    it('runs a Stop while an earlier command of the same run is still running', async () => {
      const testApp = await app('stop-runs');
      try {
        await save(testApp.get(RunRepository), 'proj-1', 'implement', 'waiting');
        const commands = testApp.get(CommandService);
        const events: string[] = [];
        const entered = gate();
        const release = gate();
        commands.register('resume', async () => {
          events.push('resume start');
          entered.open();
          await release.opened;
          events.push('resume end');
          return started;
        });
        commands.register('stop', async () => {
          events.push('stop');
          return { key: 'proj-1', status: 'stopped' };
        });

        const resume = commands.submit('resume', 'proj-1', {}, { idempotencyKey: 'resume' });
        await entered.opened;
        await commands.submit('stop', 'proj-1', {}, { idempotencyKey: 'stop' });
        expect(events).toEqual(['resume start', 'stop']);
        release.open();
        await resume;
        await backgroundWork.settled();

        expect(events).toEqual(['resume start', 'stop', 'resume end']);
      } finally {
        await closed(testApp);
      }
    });

    it('counts a Stop as background work until it ends, while the queue holds nothing', async () => {
      const testApp = await app('stop-counted');
      try {
        await save(testApp.get(RunRepository), 'proj-1', 'implement', 'waiting');
        const commands = testApp.get(CommandService);
        const release = gate();
        commands.register('stop', async () => {
          await release.opened;
          return { key: 'proj-1', status: 'stopped' };
        });

        await commands.accept('stop', 'proj-1', {}, { idempotencyKey: 'stop' });
        expect(backgroundWork.left()).toContain('CommandService');
        release.open();
        await backgroundWork.settled();

        expect(backgroundWork.left()).toEqual([]);
      } finally {
        await closed(testApp);
      }
    });
  });

  describe('a new run and the credentials of its agents', () => {
    const claudeAgents = { main: { plan: [{ runtime: 'claude', model: 'opus' }] } };
    const claude = fakeConnection({ id: 'claude', fields: ['ANTHROPIC_API_KEY'], envName: 'ANTHROPIC_API_KEY' });

    async function start(
      testApp: Awaited<ReturnType<typeof app>>,
      create: { targetPath: null; startedBy?: string | null; agents?: StoredAgents },
      key = 'proj-1',
    ) {
      const commands = testApp.get(CommandService);
      commands.register('start', jest.fn().mockResolvedValue(started));
      return commands.submit('start', key, { key }, { create });
    }

    it('accepts a starter with their own Claude connection', async () => {
      const testApp = await app('own');
      try {
        await testApp.get(PersonalCredentials).store(claude, 'ann', { ANTHROPIC_API_KEY: 'sk-ant-ann-1234' }, null);
        await start(testApp, { targetPath: null, startedBy: 'ann', agents: claudeAgents });
        expect(await testApp.get(RunRepository).findRun('proj-1')).not.toBeNull();
      } finally {
        await closed(testApp);
      }
    });

    it('accepts agents that name a level before the model list of their runtime is loaded', async () => {
      const testApp = await app('level', FAKE_MODEL_KEY);
      try {
        const cursor = fakeConnection({ id: 'cursor', fields: ['CURSOR_API_KEY'] });
        await testApp.get(PersonalCredentials).store(cursor, 'ann', { CURSOR_API_KEY: 'crsr-ann-1234' }, null);
        const levels = { main: { plan: [{ runtime: 'cursor', model: 'grok-4.7', effort: 'high' }] } };
        expect(runtimeFor('cursor').listLoaded()).toBe(false);
        await start(testApp, { targetPath: null, startedBy: 'ann', agents: levels });
        expect(await testApp.get(RunRepository).findRun('proj-1')).not.toBeNull();
      } finally {
        await closed(testApp);
      }
    });

    it('refuses a starter without one, names the runtime with the link and stores no run', async () => {
      const testApp = await app('none');
      try {
        const refused = start(testApp, { targetPath: null, startedBy: 'bob', agents: claudeAgents });
        await expect(refused).rejects.toMatchObject({ status: 422 });
        await expect(refused).rejects.toThrow(missingCredential('claude'));
        expect(await testApp.get(RunRepository).findRun('proj-1')).toBeNull();
        expect(await testApp.get<Repository<CommandEntity>>(getRepositoryToken(CommandEntity)).count()).toBe(0);
      } finally {
        await closed(testApp);
      }
    });

    it('accepts a start with env keys only', async () => {
      const testApp = await app('env', FAKE_MODEL_KEY);
      try {
        await start(testApp, { targetPath: null, startedBy: 'bob' });
        expect(await testApp.get(RunRepository).findRun('proj-1')).not.toBeNull();
      } finally {
        await closed(testApp);
      }
    });

    it('does not refuse a replay of a run that already exists', async () => {
      const testApp = await app('replay');
      try {
        await save(testApp.get(RunRepository), 'proj-1', 'implement', 'waiting');
        await start(testApp, { targetPath: null, startedBy: 'bob', agents: claudeAgents });
        expect(await testApp.get<Repository<CommandEntity>>(getRepositoryToken(CommandEntity)).count()).toBe(1);
      } finally {
        await closed(testApp);
      }
    });
  });
});
