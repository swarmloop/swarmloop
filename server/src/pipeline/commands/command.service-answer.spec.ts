import 'reflect-metadata';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { seededBoot } from '../../api/runs-boot.spec-helpers';
import { backgroundWork } from '../../core/runtime/background-work';
import { RunRepository } from '../../history/runs/run.repository';
import { save } from '../../testing/runs.spec-helpers';
import { CommandService } from './command.service';

describe('CommandService, a run that a writer holds', () => {
  async function held() {
    const testApp = await seededBoot(await mkdtemp(join(tmpdir(), 'swarmloop-command-answer-')));
    const runs = testApp.get(RunRepository);
    await save(runs, 'proj-1', 'implement', 'waiting');
    await runs.claim('proj-1', 'implement');
    return testApp;
  }

  it('admits an answer', async () => {
    const testApp = await held();
    try {
      const commands = testApp.get(CommandService);
      const handler = jest.fn().mockResolvedValue({ key: 'proj-1', status: 'started' });
      commands.register('answer', handler);

      await commands.submit('answer', 'proj-1', { answers: [] });

      expect(handler).toHaveBeenCalledTimes(1);
    } finally {
      await backgroundWork.settled();
      await testApp.close();
    }
  });

  it.each(['start', 'resume', 'rebase'] as const)('still refuses %s with RUN_BUSY', async (type) => {
    const testApp = await held();
    try {
      const commands = testApp.get(CommandService);
      const handler = jest.fn();
      commands.register(type, handler);

      await expect(commands.submit(type, 'proj-1', {})).rejects.toMatchObject({ response: { code: 'RUN_BUSY' } });
      expect(handler).not.toHaveBeenCalled();
    } finally {
      await backgroundWork.settled();
      await testApp.close();
    }
  });
});
