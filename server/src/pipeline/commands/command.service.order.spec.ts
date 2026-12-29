import 'reflect-metadata';
import { save } from '../../testing/runs.spec-helpers';
import { RunRepository } from '../../history/runs/run.repository';
import { backgroundWork } from '../../core/runtime/background-work';
import { CommandService } from './command.service';
import { app, closed, started } from './command.service.spec-helpers';

describe('CommandService', () => {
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
});
