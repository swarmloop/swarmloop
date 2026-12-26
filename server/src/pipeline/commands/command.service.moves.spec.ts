import 'reflect-metadata';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { seededBoot } from '../../api/runs-boot.spec-helpers';
import { backgroundWork } from '../../core/runtime/background-work';
import { CommandRepository } from '../../history/commands/command.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { RunMoves } from '../../steps/shared/base-moves/run-moves';
import { save } from '../../testing/runs.spec-helpers';
import { CommandService } from './command.service';

const started = { key: 'proj-1', status: 'started' };

/** The commands the test started end before the app closes, so none queries a closed database. */
async function closed(testApp: Awaited<ReturnType<typeof app>>): Promise<void> {
  await backgroundWork.settled();
  await testApp.close();
}

async function app(name: string) {
  return seededBoot(await mkdtemp(join(tmpdir(), `swarmloop-command-${name}-`)));
}

describe('CommandService, the moves of a run in flight', () => {
  /** Whether the run's moves have settled after the queued work had its turns. */
  async function settledNow(moves: RunMoves, key: string): Promise<boolean> {
    let done = false;
    void moves.whenNoMove(key).then(() => (done = true));
    await new Promise((resolve) => setImmediate(resolve));
    return done;
  }

  it('keeps an accepted rebase in flight from its acceptance to the end of its handler, and no other command', async () => {
    const testApp = await app('moves');
    try {
      await save(testApp.get(RunRepository), 'proj-1', 'implement', 'waiting');
      const commands = testApp.get(CommandService);
      const moves = testApp.get(RunMoves);
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      commands.register('rebase', async () => {
        await held;
        return started;
      });
      commands.register('resume', async () => started);

      await commands.accept('resume', 'proj-1', {}, { idempotencyKey: 'plain' });
      expect(await settledNow(moves, 'proj-1')).toBe(true);
      const { command } = await commands.accept('rebase', 'proj-1', {}, { idempotencyKey: 'move' });
      expect(await settledNow(moves, 'proj-1')).toBe(false);
      release();
      await commands.outcome(command);

      expect(await settledNow(moves, 'proj-1')).toBe(true);
    } finally {
      await closed(testApp);
    }
  });

  it('keeps a rebase that a restart requeued in flight until its handler ends', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-command-moves-restart-'));
    const first = await seededBoot(root);
    try {
      await save(first.get(RunRepository), 'proj-1', 'implement', 'waiting');
      const repository = first.get(CommandRepository);
      const accepted = await repository.accept({
        type: 'rebase',
        key: 'proj-1',
        payload: {},
        admit: () => undefined,
      });
      await repository.start(accepted.command.id);
    } finally {
      await first.close();
    }
    const second = await seededBoot(root);
    try {
      const commands = second.get(CommandService);
      const moves = second.get(RunMoves);
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      commands.register('rebase', async () => {
        await held;
        return started;
      });

      await commands.recover();
      expect(await settledNow(moves, 'proj-1')).toBe(false);
      release();
      await backgroundWork.settled();

      expect(await settledNow(moves, 'proj-1')).toBe(true);
    } finally {
      await second.close();
    }
  });
});
