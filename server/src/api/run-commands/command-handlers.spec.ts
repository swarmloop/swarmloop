import 'reflect-metadata';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { CommandService } from '../../pipeline/commands/command.service';
import { RunRepository } from '../../history/runs/run.repository';
import { save } from '../../testing/runs.spec-helpers';
import { seededBoot } from '../runs-boot.spec-helpers';
import { CommandHandlers } from './command-handlers';
import { RunCommandsService } from './run-commands.service';

describe('command handlers', () => {
  it('hands the id of a Replay command through its registered handler to the pipeline', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-handlers-replay-'));
    const pipeline = { startDetached: jest.fn(), replay: jest.fn().mockResolvedValue({ kind: 'started' }) };
    const app = await seededBoot(root, pipeline);
    try {
      await save(app.get(RunRepository), 'proj-16', 'implement', 'waiting');
      new CommandHandlers(
        app.get(CommandService),
        {} as never,
        app.get(RunCommandsService),
        {} as never,
        {} as never,
        {} as never,
        { register: jest.fn() } as never,
        {} as never,
        {} as never,
        {} as never,
        { claim: async () => undefined } as never,
        {} as never,
      ).onModuleInit();

      const { receipt } = await app
        .get(CommandService)
        .submit('replay', 'proj-16', { step: 'plan-improve', prompt: 'Split it again' });

      expect(pipeline.replay).toHaveBeenCalledWith(
        'proj-16',
        'plan-improve',
        'Split it again',
        undefined,
        expect.any(Function),
        receipt.commandId,
      );
    } finally {
      await app.close();
    }
  });
});
