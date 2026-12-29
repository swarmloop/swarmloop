import 'reflect-metadata';
import { ConflictException } from '@nestjs/common';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { seededBoot } from '../../api/runs-boot.spec-helpers';
import { RunCommandsService } from '../../api/run-commands/run-commands.service';
import { RunStop } from '../../agent/run/stop';
import { backgroundWork } from '../../core/runtime/background-work';
import { haltSignal, runInHaltScope } from '../../core/runtime/halt-scope';
import { refusedAsBusy } from '../../history/commands/run-busy';
import { RunRepository } from '../../history/runs/run.repository';
import { writeRunState } from '../../history/run-state';
import { REASON } from '../../contract/states/run-state';
import { save } from '../../testing/runs.spec-helpers';
import { CommandService } from './command.service';
import type { Interrupted } from '../lifecycle/interrupt/running';

const started = { key: 'proj-1', status: 'started' };

async function app(name: string, pipeline?: Parameters<typeof seededBoot>[1]) {
  return seededBoot(await mkdtemp(join(tmpdir(), `swarmloop-command-${name}-`)), pipeline);
}

/** A run that a process holds: running, owned by this process. */
async function heldRun(testApp: Awaited<ReturnType<typeof app>>): Promise<void> {
  const runs = testApp.get(RunRepository);
  await save(runs, 'proj-1', 'implement', 'running');
  await runs.change('proj-1', (row) => {
    row.ownerPid = process.pid;
  });
}

/** Whether the command was refused as busy, the refusal a Resume of a running run gets. */
async function refusedBusy(promise: Promise<unknown>): Promise<boolean> {
  try {
    await promise;
    return false;
  } catch (error) {
    return refusedAsBusy(error);
  }
}

describe('CommandService, the halt of the command submitter', () => {
  it('a command submitted inside an aborted halt scope runs with no halt signal', async () => {
    const testApp = await app('leaving-scope');
    try {
      await save(testApp.get(RunRepository), 'proj-1', 'implement', 'waiting');
      const commands = testApp.get(CommandService);
      const seen: (AbortSignal | undefined)[] = [];
      commands.register('resume', async () => {
        seen.push(haltSignal());
        return started;
      });
      commands.register('stop', async () => {
        seen.push(haltSignal());
        return started;
      });
      const halted = new AbortController();
      halted.abort(new Error('halted'));

      const queued = await runInHaltScope(halted.signal, () =>
        commands.accept('resume', 'proj-1', {}, { idempotencyKey: 'queued' }),
      );
      const stopping = await runInHaltScope(halted.signal, () =>
        commands.accept('stop', 'proj-1', {}, { idempotencyKey: 'stopping' }),
      );
      await commands.outcome(queued.command);
      await commands.outcome(stopping.command);

      expect(seen).toEqual([undefined, undefined]);
    } finally {
      await backgroundWork.settled();
      await testApp.close();
    }
  });
});

describe('CommandService, admitting a Resume of a held run', () => {
  it('lets a person and a planner resume a halted held run, and refuses the machine and a Resume with no sender', async () => {
    const testApp = await app('leaving-admit');
    try {
      await heldRun(testApp);
      const commands = testApp.get(CommandService);
      commands.register('resume', async () => started);
      testApp.get(RunStop).halt('proj-1');

      const person = await commands.accept('resume', 'proj-1', { by: 'person' }, { idempotencyKey: 'person' });
      const planner = await commands.accept(
        'resume',
        'proj-1',
        { by: 'planner', level: 1 },
        { idempotencyKey: 'plan' },
      );
      await commands.outcome(person.command);
      await commands.outcome(planner.command);

      expect(
        await refusedBusy(commands.accept('resume', 'proj-1', { by: 'machine' }, { idempotencyKey: 'machine' })),
      ).toBe(true);
      expect(await refusedBusy(commands.accept('resume', 'proj-1', {}, { idempotencyKey: 'none' }))).toBe(true);
    } finally {
      await backgroundWork.settled();
      await testApp.close();
    }
  });

  it('refuses a person resume of a held run that is not halted as busy', async () => {
    const testApp = await app('leaving-not-halted');
    try {
      await heldRun(testApp);
      const commands = testApp.get(CommandService);
      commands.register('resume', async () => started);

      expect(
        await refusedBusy(commands.accept('resume', 'proj-1', { by: 'person' }, { idempotencyKey: 'person' })),
      ).toBe(true);
    } finally {
      await backgroundWork.settled();
      await testApp.close();
    }
  });
});

describe('RunCommandsService.resume of a halted run whose drive has not left', () => {
  /** A pipeline whose interrupt waits until the test answers it, and which says when it was asked. */
  function leavingPipeline() {
    let asked!: () => void;
    const askedNow = new Promise<void>((resolve) => (asked = resolve));
    let answer!: (value: Interrupted) => void;
    // The drive is claimed until the interrupt answers `left`: a claimed drive reads the run as working.
    let claimed = true;
    const interrupt = jest.fn(() => {
      asked();
      return new Promise<Interrupted>((resolve) => (answer = resolve));
    });
    const hold = { stopped: jest.fn(() => false), release: jest.fn() };
    const pipeline = {
      startDetached: jest.fn().mockResolvedValue({ kind: 'started' }),
      claimed: () => claimed,
      interrupt,
    };
    const leave = (value: Interrupted) => {
      if (value.kind === 'left') claimed = false;
      answer(value);
    };
    return { pipeline, askedNow, interrupt, hold, answer: leave };
  }

  async function resumeWaiting(testApp: Awaited<ReturnType<typeof app>>) {
    const runs = testApp.get(RunRepository);
    await save(runs, 'proj-1', 'implement', 'waiting');
    await runs.change('proj-1', (row) => {
      writeRunState(row, { status: 'stopped', reason: { code: REASON.stopped, message: 'Stopped.' } });
    });
    testApp.get(RunStop).halt('proj-1');
    const service = testApp.get(RunCommandsService);
    testApp.get(CommandService).register('resume', (key) => service.resume(key));
  }

  it('takes the Resume and starts nothing while the drive has not left, also when the row reads stopped', async () => {
    const world = leavingPipeline();
    const testApp = await app('leaving-resume-wait', world.pipeline);
    try {
      await resumeWaiting(testApp);
      const pending = testApp.get(CommandService).submit('resume', 'proj-1', {});
      await world.askedNow;

      expect(world.interrupt).toHaveBeenCalledWith('proj-1', { command: 'resume' });
      expect(world.pipeline.startDetached).not.toHaveBeenCalled();

      world.answer({ kind: 'left', hold: world.hold });
      await pending;

      expect(world.hold.release).toHaveBeenCalledTimes(1);
      expect(world.pipeline.startDetached).toHaveBeenCalledTimes(1);
    } finally {
      await backgroundWork.settled();
      await testApp.close();
    }
  });

  it('ends refused and starts nothing when a Stop overtakes the wait', async () => {
    const world = leavingPipeline();
    const testApp = await app('leaving-resume-overtaken', world.pipeline);
    try {
      await resumeWaiting(testApp);
      const pending = testApp.get(CommandService).submit('resume', 'proj-1', {});
      await world.askedNow;

      world.answer({ kind: 'stopped' });

      await expect(pending).rejects.toBeInstanceOf(ConflictException);
      expect(world.pipeline.startDetached).not.toHaveBeenCalled();
    } finally {
      await backgroundWork.settled();
      await testApp.close();
    }
  });

  it('ends refused, releases the hold, and starts nothing when the hold reads stopped', async () => {
    const world = leavingPipeline();
    world.hold.stopped.mockReturnValue(true);
    const testApp = await app('leaving-resume-held-stopped', world.pipeline);
    try {
      await resumeWaiting(testApp);
      const pending = testApp.get(CommandService).submit('resume', 'proj-1', {});
      await world.askedNow;

      world.answer({ kind: 'left', hold: world.hold });

      await expect(pending).rejects.toBeInstanceOf(ConflictException);
      expect(world.hold.release).toHaveBeenCalledTimes(1);
      expect(world.pipeline.startDetached).not.toHaveBeenCalled();
    } finally {
      await backgroundWork.settled();
      await testApp.close();
    }
  });
});

describe('RunCommandsService.replay of a run a Stop stores while the step leaves', () => {
  it("refuses a planner's replay that a stored Stop overtook, and lets a person's replay go on", async () => {
    let asked!: () => void;
    const askedNow = new Promise<void>((resolve) => (asked = resolve));
    let answer!: (value: Interrupted) => void;
    const hold = { stopped: () => false, release: jest.fn() };
    const interrupt = jest.fn((_key: string, _options: { command: string }) => {
      asked();
      return new Promise<Interrupted>((resolve) => (answer = resolve));
    });
    const startDetached = jest.fn().mockResolvedValue({ kind: 'started' });
    // The pattern of PipelineService.replay: the interrupt, `before` once the step has left, the hold released in finally.
    const replay = jest.fn(
      async (key: string, _name: string, _text: string, _start: unknown, before: () => Promise<void>) => {
        const interrupted = await interrupt(key, { command: 'replay' });
        if (interrupted.kind === 'stopped') return interrupted;
        try {
          await before();
        } finally {
          interrupted.hold.release();
        }
        return startDetached(key);
      },
    );
    const testApp = await app('leaving-replay-stored-stop', { startDetached, interrupt, replay, claimed: () => false });
    try {
      const runs = testApp.get(RunRepository);
      await save(runs, 'proj-1', 'implement', 'waiting');
      const service = testApp.get(RunCommandsService);

      const planner = service.replay('proj-1', 'implement', 'again', undefined, { by: 'planner', level: 0 });
      await askedNow;
      // The Stop was still at work when the replay asked: it stores the run stopped before the step leaves.
      await runs.change('proj-1', (row) => {
        writeRunState(row, { status: 'stopped', reason: { code: REASON.stopped, message: 'Stopped.' } });
      });
      const generation = (await runs.findRun('proj-1'))?.generation;
      answer({ kind: 'left', hold });

      await expect(planner).rejects.toBeInstanceOf(ConflictException);
      expect(hold.release).toHaveBeenCalledTimes(1);
      expect(startDetached).not.toHaveBeenCalled();
      expect((await runs.findRun('proj-1'))?.generation).toBe(generation);

      interrupt.mockImplementation(async () => ({ kind: 'left', hold }));
      await service.replay('proj-1', 'implement', 'again', undefined, { by: 'person', level: null });
      expect(startDetached).toHaveBeenCalledTimes(1);
    } finally {
      await backgroundWork.settled();
      await testApp.close();
    }
  });
});
