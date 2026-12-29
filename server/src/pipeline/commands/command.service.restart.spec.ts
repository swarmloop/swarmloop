import 'reflect-metadata';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { CommandType } from '../../contract/commands/command';
import { SUBTASKS_KIND, type Subtask } from '../../contract/steps/subtask';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { DocumentRepository } from '../../history/documents/document.repository';
import { CommandRepository } from '../../history/commands/command.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { writeRunState } from '../../history/run-state';
import { RunCommandsService } from '../../api/run-commands/run-commands.service';
import { seededBoot } from '../../api/runs-boot.spec-helpers';
import { save } from '../../testing/runs.spec-helpers';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { backgroundWork } from '../../core/runtime/background-work';
import { CommandService } from './command.service';

const task = (id: string, status: Subtask['status']): Subtask => ({
  id,
  title: `Task ${id}`,
  description: `Do ${id}.`,
  depends: [],
  files: [],
  proof: '',
  status,
});

/** An epic at implement with a started part and a part that has not started. */
async function seedEpic(app: Awaited<ReturnType<typeof seededBoot>>) {
  const runs = app.get(RunRepository);
  const documents = app.get(DocumentRepository);
  const parent = await save(runs, 'proj-restart', 'implement', 'waiting');
  parent.epicAt = '2026-01-01T00:00:00.000Z';
  writeRunState(parent, {
    status: 'waiting',
    currentStep: 'implement',
    reason: { code: ERROR_CODES.SUBTASKS_RUNNING, message: 'waits for its subtasks' },
  });
  await storeRun(runs, parent);
  const parts: [Subtask, string][] = [
    [task('a', 'running'), 'checks'],
    [task('b', 'waiting'), 'requirements'],
  ];
  await documents.putDocument(parent, SUBTASKS_KIND, JSON.stringify(parts.map(([part]) => part)));
  for (const [part, step] of parts) {
    const child = await save(runs, `proj-restart-${part.id}`, step, 'waiting');
    child.parentRunId = parent.id;
    child.taskId = part.id;
    await storeRun(runs, child);
  }
  return parent;
}

describe('command recovery after a restart', () => {
  it.each<[CommandType, Record<string, unknown>]>([
    ['replay', { step: 'plan-improve', prompt: 'Split it again' }],
    ['skip', { taskId: 'a' }],
    ['resume', { prompt: 'go' }],
  ])('runs a %s that was executing at a crash again, with the same command id', async (type, payload) => {
    const root = await mkdtemp(join(tmpdir(), `swarmloop-command-restart-${type}-`));
    const first = await seededBoot(root);
    let acceptedId = '';
    try {
      await save(first.get(RunRepository), 'proj-1', 'implement', 'waiting');
      const repository = first.get(CommandRepository);
      const accepted = await repository.accept({ type, key: 'proj-1', payload, admit: () => undefined });
      acceptedId = accepted.command.id;
      await repository.start(acceptedId);
    } finally {
      await first.close();
    }
    const second = await seededBoot(root);
    try {
      const commands = second.get(CommandService);
      const ran: unknown[][] = [];
      commands.register(type, async (...call) => {
        ran.push(call);
        return { key: 'proj-1', status: 'started' };
      });

      await commands.recover();
      await backgroundWork.settled();

      expect(ran).toEqual([['proj-1', payload, { commandId: acceptedId, actor: null }]]);
      expect((await second.get(CommandRepository).find(acceptedId))?.state).toBe('succeeded');
    } finally {
      await second.close();
    }
  });

  it.each<[CommandType, Record<string, unknown>]>([
    ['replay', { step: 'plan-improve', prompt: 'Split it again' }],
    ['skip', { taskId: 'a' }],
    ['resume', { prompt: 'go' }],
  ])('settles a cut %s that a Stop of its run came after as overtaken, and runs it no more', async (type, payload) => {
    const root = await mkdtemp(join(tmpdir(), `swarmloop-command-overtaken-${type}-`));
    const first = await seededBoot(root);
    let overtakenId = '';
    try {
      await save(first.get(RunRepository), 'proj-1', 'implement', 'waiting');
      const repository = first.get(CommandRepository);
      const accepted = await repository.accept({ type, key: 'proj-1', payload, admit: () => undefined });
      overtakenId = accepted.command.id;
      await repository.start(overtakenId);
      await repository.accept({ type: 'stop', key: 'proj-1', payload: {}, admit: () => undefined });
    } finally {
      await first.close();
    }
    const second = await seededBoot(root);
    try {
      const commands = second.get(CommandService);
      const ran: unknown[][] = [];
      commands.register(type, async (...call) => {
        ran.push(call);
        return { key: 'proj-1', status: 'started' };
      });
      commands.register('stop', async () => ({ key: 'proj-1', status: 'stopped' }));

      await commands.recover();
      await backgroundWork.settled();

      expect(ran).toEqual([]);
      expect(await second.get(CommandRepository).find(overtakenId)).toMatchObject({
        state: 'failed',
        result: expect.stringContaining('overtaken by a Stop'),
      });
    } finally {
      await second.close();
    }
  });

  it('runs a Replay twice with one command id as one replay: one generation and the same parts', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-command-replay-twice-'));
    // The pipeline's replay is a stub that runs `before` once the step has left, as the epic replay spec does.
    const app = await seededBoot(root, {
      startDetached: jest.fn(),
      replay: jest.fn(async (_key, _name, _prompt, _start, before) => {
        await before?.(() => false);
        return { kind: 'started' };
      }),
    });
    try {
      const runs = app.get(RunRepository);
      const commands = app.get(RunCommandsService);
      await seedEpic(app);
      // A removed part's own remove runs as a command, as it does in the server.
      app.get(CommandService).register('remove', async (key) => commands.remove(key));
      const generation = async () => (await runs.findRun('proj-restart'))!.generation;
      const parts = () =>
        Promise.all(['proj-restart-a', 'proj-restart-b'].map(async (key) => (await runs.findRun(key))?.key ?? null));
      const generationBefore = await generation();

      await commands.replay('proj-restart', 'plan-improve', 'Split it again', undefined, undefined, 'replay-1');
      const once = [await generation(), await parts()];
      await expect(
        commands.replay('proj-restart', 'plan-improve', 'Split it again', undefined, undefined, 'replay-1'),
      ).resolves.toBeDefined();

      expect(once).toEqual([generationBefore + 1, ['proj-restart-a', null]]);
      expect([await generation(), await parts()]).toEqual(once);
    } finally {
      await app.close();
    }
  });
});
