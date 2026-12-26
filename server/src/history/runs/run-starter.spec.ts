import type { RunEntity } from './run.entity';
import { starterOf, startersOf } from './run-starter';

type Row = Pick<RunEntity, 'id' | 'startedBy' | 'parentRunId'>;

function runsOf(rows: Row[]) {
  const reads: number[][] = [];
  return {
    reads,
    startedByOf: async (ids: readonly number[]) => {
      reads.push([...ids]);
      return new Map(rows.filter((row) => ids.includes(row.id)).map((row) => [row.id, row.startedBy]));
    },
  };
}

describe('starterOf', () => {
  it('gives the starter of a top-level run', async () => {
    const run = { id: 1, startedBy: 'ann', parentRunId: null };
    expect(await starterOf(runsOf([run]), run)).toBe('ann');
  });

  it('gives a subtask the starter of its parent', async () => {
    const parent = { id: 1, startedBy: 'ann', parentRunId: null };
    const subtask = { id: 2, startedBy: 'machine', parentRunId: 1 };
    expect(await starterOf(runsOf([parent, subtask]), subtask)).toBe('ann');
  });

  it('gives null for a run with no starter', async () => {
    const run = { id: 1, startedBy: null, parentRunId: null };
    expect(await starterOf(runsOf([run]), run)).toBeNull();
  });

  it('gives null for a subtask whose parent has no starter or is gone', async () => {
    const parent = { id: 1, startedBy: null, parentRunId: null };
    const subtask = { id: 2, startedBy: 'ann', parentRunId: 1 };
    const orphan = { id: 3, startedBy: 'ann', parentRunId: 99 };
    expect(await starterOf(runsOf([parent, subtask, orphan]), subtask)).toBeNull();
    expect(await starterOf(runsOf([parent, subtask, orphan]), orphan)).toBeNull();
  });
});

describe('startersOf', () => {
  it('gives each run the answer of the single form and reads a shared parent once', async () => {
    const parent = { id: 1, startedBy: 'ann', parentRunId: null };
    const other = { id: 2, startedBy: 'bob', parentRunId: null };
    const first = { id: 3, startedBy: 'machine', parentRunId: 1 };
    const second = { id: 4, startedBy: 'machine', parentRunId: 1 };
    const third = { id: 5, startedBy: 'machine', parentRunId: 2 };
    const orphan = { id: 6, startedBy: 'ann', parentRunId: 99 };
    const runs = runsOf([parent, other, first, second, third, orphan]);
    const list = [parent, first, second, third, orphan];
    const alone = await Promise.all(
      list.map((run) => starterOf(runsOf([parent, other, first, second, third, orphan]), run)),
    );
    expect(await startersOf(runs, list)).toEqual(alone);
    expect(alone).toEqual(['ann', 'ann', 'ann', 'bob', null]);
    expect(runs.reads).toEqual([[1, 2, 99]]);
  });
});
