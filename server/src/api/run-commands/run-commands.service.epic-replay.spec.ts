import 'reflect-metadata';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { REASON } from '../../contract/states/run-state';
import { etaPhase } from '../../contract/views/eta';
import { storedState, writeRunState } from '../../history/run-state';
import { RunRepository } from '../../history/runs/run.repository';
import { CommandService } from '../../pipeline/commands/command.service';
import type { SubtaskStart } from '../../steps/shared/subtasks/subtask-ops';
import { save } from '../../testing/runs.spec-helpers';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { seededBoot } from '../runs-boot.spec-helpers';
import { RunCommandsService } from './run-commands.service';

describe('replaying an epic from plan-improve', () => {
  it.each<[string, SubtaskStart | undefined]>([
    ['the run’s own planner', { by: 'person', level: null }],
    ['the backlog planner', undefined],
  ])('never records the epic as stopped by a person for %s', async (_name, start) => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-epic-replay-'));
    const seen: { state: string; code?: string; phase: string }[] = [];
    const record = async (runs: RunRepository): Promise<void> => {
      const parent = await runs.findRun('proj-mark');
      if (!parent) return;
      const { state, reason } = storedState(parent);
      seen.push({ state, code: reason?.code, phase: etaPhase(state, reason) });
    };
    const pipeline = {
      startDetached: jest.fn(),
      halt: jest.fn().mockResolvedValue(null),
      stop: jest.fn().mockResolvedValue({ exitCode: 0, message: 'ok' }),
      replay: jest.fn(),
    };
    const app = await seededBoot(root, pipeline);
    try {
      const runs = app.get(RunRepository);
      pipeline.replay.mockImplementation(async () => {
        await record(runs);
        return { exitCode: 0, message: 'proj-mark started' };
      });
      const parent = await save(runs, 'proj-mark', 'implement', 'waiting');
      parent.epicAt = '2026-01-01T00:00:00.000Z';
      writeRunState(parent, {
        status: 'waiting',
        currentStep: 'implement',
        reason: { code: ERROR_CODES.SUBTASKS_RUNNING, message: 'waits for its subtasks' },
      });
      await storeRun(runs, parent);
      const child = await save(runs, 'proj-mark-a', 'implement', 'waiting');
      child.parentRunId = parent.id;
      child.taskId = 'a';
      await storeRun(runs, child);
      const commands = app.get(RunCommandsService);
      app.get(CommandService).register('remove', async (key) => {
        await record(runs);
        return commands.remove(key);
      });

      await commands.replay('proj-mark', 'plan-improve', 'Split it again', undefined, start);

      expect(seen).toHaveLength(2);
      for (const held of seen) {
        expect(held.state).not.toBe('stopped');
        expect(held.code).not.toBe(REASON.stopped);
        expect(held.phase).not.toBe('person');
      }
      expect(await runs.findRun('proj-mark-a')).toBeNull();
    } finally {
      await app.close();
    }
  });
});
