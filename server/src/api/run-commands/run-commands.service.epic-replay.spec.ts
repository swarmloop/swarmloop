import 'reflect-metadata';
import { mkdtemp } from 'fs/promises';
import { ConflictException } from '@nestjs/common';
import { tmpdir } from 'os';
import { join } from 'path';
import { SUBTASKS_KIND, type Subtask } from '../../contract/steps/subtask';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { REASON } from '../../contract/states/run-state';
import { etaPhase } from '../../contract/views/eta';
import { DocumentRepository } from '../../history/documents/document.repository';
import { FlowRepository } from '../../history/documents/flow.repository';
import { storedState, writeRunState } from '../../history/run-state';
import { RunRepository } from '../../history/runs/run.repository';
import { CommandService } from '../../pipeline/commands/command.service';
import type { SubtaskStart } from '../../steps/shared/subtasks/subtask-ops';
import { save } from '../../testing/runs.spec-helpers';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { seededBoot } from '../runs-boot.spec-helpers';
import { RunCommandsService } from './run-commands.service';

const task = (id: string, status: Subtask['status']): Subtask => ({
  id,
  title: `Task ${id}`,
  description: `Do ${id}.`,
  depends: [],
  files: [],
  proof: '',
  status,
});

/** An epic at implement whose stored plan has the tasks, each with a part at its step. The parent stays as the pass left it. */
async function seedEpic(app: Awaited<ReturnType<typeof seededBoot>>, parts: [Subtask, string][]) {
  const runs = app.get(RunRepository);
  const parent = await save(runs, 'proj-mark', 'implement', 'waiting');
  parent.epicAt = '2026-01-01T00:00:00.000Z';
  writeRunState(parent, {
    status: 'waiting',
    currentStep: 'implement',
    reason: { code: ERROR_CODES.SUBTASKS_RUNNING, message: 'waits for its subtasks' },
  });
  await storeRun(runs, parent);
  await app.get(DocumentRepository).putDocument(parent, SUBTASKS_KIND, JSON.stringify(parts.map(([part]) => part)));
  for (const [part, step] of parts) {
    const child = await save(runs, `proj-mark-${part.id}`, step, 'waiting');
    child.parentRunId = parent.id;
    child.taskId = part.id;
    await storeRun(runs, child);
  }
}

/** The parent's state each time `record` runs, which the replay's own steps call: the epic is never a stopped one. */
function recorder(runs: () => RunRepository) {
  const seen: { state: string; code?: string; phase: string }[] = [];
  const record = async (): Promise<void> => {
    const parent = await runs().findRun('proj-mark');
    if (!parent) return;
    const { state, reason } = storedState(parent);
    seen.push({ state, code: reason?.code, phase: etaPhase(state, reason) });
  };
  const expectNeverStopped = (): void => {
    for (const held of seen) {
      expect(held.state).not.toBe('stopped');
      expect(held.code).not.toBe(REASON.stopped);
      expect(held.phase).not.toBe('person');
    }
  };
  return { seen, record, expectNeverStopped };
}

/** The epic as it stands before a replay runs `before`: its parts, its generation and its flows. Only `before` changes them. */
async function epicState(app: Awaited<ReturnType<typeof seededBoot>>) {
  const runs = app.get(RunRepository);
  const parent = (await runs.findRun('proj-mark'))!;
  const parts = await Promise.all(['proj-mark-a', 'proj-mark-b'].map((key) => runs.findRun(key)));
  return {
    generation: parent.generation,
    flows: await app.get(FlowRepository).listFlows(parent.id),
    parts: parts.map((part) => part?.key ?? null),
  };
}

async function boot(): Promise<{
  app: Awaited<ReturnType<typeof seededBoot>>;
  pipeline: ReturnType<typeof fakePipeline>;
}> {
  const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-epic-replay-'));
  const pipeline = fakePipeline();
  return { app: await seededBoot(root, pipeline), pipeline };
}

function fakePipeline() {
  return {
    startDetached: jest.fn(),
    stop: jest.fn().mockResolvedValue({ kind: 'stopped' }),
    interrupt: jest.fn(async (_key: string): Promise<unknown> => ({
      kind: 'left',
      hold: { stopped: () => false, release: () => undefined },
    })),
    replay: jest.fn(),
  };
}

describe('replaying an epic from plan-improve', () => {
  it.each<[string, SubtaskStart | undefined]>([
    ['the run’s own planner', { by: 'person', level: null }],
    ['the backlog planner', undefined],
  ])('never records the epic as stopped by a person for %s', async (_name, start) => {
    const { app, pipeline } = await boot();
    try {
      const runs = app.get(RunRepository);
      const moments = recorder(() => runs);
      await seedEpic(app, [[task('a', 'running'), 'implement']]);
      const initial = await epicState(app);
      pipeline.replay.mockImplementation(async (_key, _name, _prompt, _start, before) => {
        // The step has left when the replay runs `before`: only then are parts removed or the generation bumped.
        await moments.record();
        expect(await epicState(app)).toEqual(initial);
        await before?.(() => false);
        return { kind: 'started' };
      });
      const commands = app.get(RunCommandsService);
      app.get(CommandService).register('remove', async (key) => {
        await moments.record();
        return commands.remove(key);
      });

      await commands.replay('proj-mark', 'plan-improve', 'Split it again', undefined, start);

      expect(moments.seen).toHaveLength(1);
      moments.expectNeverStopped();
      expect(await runs.findRun('proj-mark-a')).not.toBeNull();
    } finally {
      await app.close();
    }
  });

  it('keeps the run of a started task at checks and removes the run of a task that has not started', async () => {
    const { app, pipeline } = await boot();
    try {
      const runs = app.get(RunRepository);
      const moments = recorder(() => runs);
      await seedEpic(app, [
        [task('a', 'running'), 'checks'],
        [task('b', 'waiting'), 'requirements'],
      ]);
      const initial = await epicState(app);
      pipeline.replay.mockImplementation(async (_key, _name, _prompt, _start, before) => {
        // The step has left when the replay runs `before`: only then are parts removed or the generation bumped.
        await moments.record();
        expect(await epicState(app)).toEqual(initial);
        await before?.(() => false);
        return { kind: 'started' };
      });
      const commands = app.get(RunCommandsService);
      app.get(CommandService).register('remove', async (key) => {
        await moments.record();
        return commands.remove(key);
      });

      await commands.replay('proj-mark', 'plan-improve', 'Split it again', undefined, { by: 'person', level: null });

      expect((await runs.findRun('proj-mark-a'))?.currentStep).toBe('checks');
      expect(await runs.findRun('proj-mark-b')).toBeNull();
      expect(moments.seen).toHaveLength(2);
      moments.expectNeverStopped();
    } finally {
      await app.close();
    }
  });
});

describe('replaying an epic from research', () => {
  it('removes the run of every part on a replay from research, started ones included', async () => {
    const { app, pipeline } = await boot();
    try {
      const runs = app.get(RunRepository);
      const moments = recorder(() => runs);
      await seedEpic(app, [
        [task('a', 'running'), 'implement'],
        [task('b', 'waiting'), 'requirements'],
      ]);
      const initial = await epicState(app);
      pipeline.replay.mockImplementation(async (_key, _name, _prompt, _start, before) => {
        // The step has left when the replay runs `before`: only then are parts removed or the generation bumped.
        await moments.record();
        expect(await epicState(app)).toEqual(initial);
        await before?.(() => false);
        return { kind: 'started' };
      });
      const commands = app.get(RunCommandsService);
      app.get(CommandService).register('remove', async (key) => {
        await moments.record();
        return commands.remove(key);
      });

      await commands.replay('proj-mark', 'research', 'Split it again', undefined, { by: 'person', level: null });

      expect(await runs.findRun('proj-mark-a')).toBeNull();
      expect(await runs.findRun('proj-mark-b')).toBeNull();
      expect(moments.seen).toHaveLength(3);
      moments.expectNeverStopped();
    } finally {
      await app.close();
    }
  });
});

describe('a Stop that overtakes a replay waiting to remove the parts of an epic', () => {
  /** A replay from research, which removes every part. Its `before` gets `epicStopped`, and the interrupt of `proj-mark-a` answers `partAnswer`. */
  function replayingFromResearch(
    app: Awaited<ReturnType<typeof seededBoot>>,
    pipeline: ReturnType<typeof fakePipeline>,
    partAnswer: () => Promise<unknown>,
    epicStopped: () => boolean,
  ) {
    pipeline.replay.mockImplementation(async (_key, _name, _prompt, _start, before) => {
      await before?.(epicStopped);
      return { kind: 'started' };
    });
    let asked: () => void = () => undefined;
    const partAsked = new Promise<void>((resolve) => (asked = resolve));
    pipeline.interrupt.mockImplementation(async (key: string) => {
      if (key !== 'proj-mark-a') return { kind: 'left', hold: { stopped: () => false, release: () => undefined } };
      asked();
      return partAnswer();
    });
    const replaying = app
      .get(RunCommandsService)
      .replay('proj-mark', 'research', 'Split it again', undefined, { by: 'person', level: null });
    return { replaying, partAsked };
  }

  it('ends refused when a Stop on a working part overtakes it: no part is removed and the epic is as it was', async () => {
    const { app, pipeline } = await boot();
    try {
      await seedEpic(app, [
        [task('a', 'running'), 'checks'],
        [task('b', 'waiting'), 'requirements'],
      ]);
      const initial = await epicState(app);
      let partStops: (value: unknown) => void = () => undefined;
      const stopped = new Promise((resolve) => (partStops = resolve));
      const { replaying, partAsked } = replayingFromResearch(
        app,
        pipeline,
        () => stopped,
        () => false,
      );

      await partAsked;
      partStops({ kind: 'stopped' });

      await expect(replaying).rejects.toBeInstanceOf(ConflictException);
      expect(await epicState(app)).toEqual(initial);
    } finally {
      await app.close();
    }
  });

  it('ends refused when a Stop on the epic overtakes the removal: no part is removed and the epic is as it was', async () => {
    const { app, pipeline } = await boot();
    try {
      await seedEpic(app, [
        [task('a', 'running'), 'checks'],
        [task('b', 'waiting'), 'requirements'],
      ]);
      const initial = await epicState(app);
      let epicStopped = false;
      let partLeft: () => void = () => undefined;
      const leaving = new Promise<void>((resolve) => (partLeft = resolve));
      const { replaying, partAsked } = replayingFromResearch(
        app,
        pipeline,
        () => leaving.then(() => ({ kind: 'left', hold: { stopped: () => false, release: () => undefined } })),
        () => epicStopped,
      );

      await partAsked;
      epicStopped = true;
      partLeft();

      await expect(replaying).rejects.toBeInstanceOf(ConflictException);
      expect(await epicState(app)).toEqual(initial);
    } finally {
      await app.close();
    }
  });
});
