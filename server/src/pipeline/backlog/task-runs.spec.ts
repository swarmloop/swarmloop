import type { RunRepository } from '../../history/runs/run.repository';
import { isTaskRunOrBelow, taskRunKeys } from './task-runs';

/** `run-1` is a task's run, `part-1` and `part-2` lie below it, and `loop-a` and `loop-b` are each other's parent. */
const RUNS = [
  { id: 1, key: 'run-1', parentRunId: null },
  { id: 2, key: 'part-1', parentRunId: 1 },
  { id: 3, key: 'part-2', parentRunId: 2 },
  { id: 4, key: 'loop-a', parentRunId: 5 },
  { id: 5, key: 'loop-b', parentRunId: 4 },
];

const runs = {
  findRun: async (key: string) => RUNS.find((run) => run.key === key) ?? null,
  findById: async (id: number) => RUNS.find((run) => run.id === id) ?? null,
} as unknown as Pick<RunRepository, 'findRun' | 'findById'>;

const taskRuns = new Set(['run-1']);

describe('taskRunKeys', () => {
  it('gives the run key of each task that has one, each once', () => {
    expect(taskRunKeys([{ runKey: 'run-1' }, { runKey: null }, { runKey: 'run-1' }, { runKey: 'part-1' }])).toEqual(
      new Set(['run-1', 'part-1']),
    );
  });
});

describe('isTaskRunOrBelow', () => {
  it('accepts a task run, and a run below a task run however deep', async () => {
    expect(await isTaskRunOrBelow(runs, 'run-1', taskRuns)).toBe(true);
    expect(await isTaskRunOrBelow(runs, 'part-1', taskRuns)).toBe(true);
    expect(await isTaskRunOrBelow(runs, 'part-2', taskRuns)).toBe(true);
  });

  it('refuses a run with no task run above it, a run that does not exist, and a chain that loops back and never meets one', async () => {
    expect(await isTaskRunOrBelow(runs, 'loop-a', taskRuns)).toBe(false);
    expect(await isTaskRunOrBelow(runs, 'gone', taskRuns)).toBe(false);
  });
});
