import type { RunEntity } from '../../../history/entities';
import { dependencyChips } from './dependencies';

function task(id: number, slug: string | null, over: Partial<RunEntity> = {}): RunEntity {
  return {
    id,
    key: `${slug}-key`,
    taskId: slug,
    taskStatus: null,
    status: 'running',
    state: 'working',
    stateReason: null,
    ...over,
  } as RunEntity;
}

function chipsFor(rows: RunEntity[], depends: Record<number, number[]>, needed: Record<number, number[]>) {
  const dependencies = {
    dependenciesOf: async (ids: number[]) => new Map(ids.flatMap((id) => (depends[id] ? [[id, depends[id]]] : []))),
    dependentsOf: async (ids: number[]) => new Map(ids.flatMap((id) => (needed[id] ? [[id, needed[id]]] : []))),
  };
  const runs = {
    taskStateRows: async (ids: number[]) => ids.flatMap((id) => rows.find((row) => row.id === id) ?? []),
  };
  return (run: RunEntity) => dependencyChips(dependencies as never, runs as never, run);
}

describe('dependencyChips', () => {
  const merged = task(1, 'f95', { taskStatus: 'merged' });
  const open = task(2, 'f96');
  const mine = task(3, 'f121');
  const after = task(4, 'f130');

  it('marks a dependency that is merged and one that is not', async () => {
    const chips = chipsFor([merged, open, mine], { 3: [1, 2] }, {});
    expect((await chips(mine)).dependsOn).toEqual([
      { key: 'f95-key', slug: 'f95', merged: true },
      { key: 'f96-key', slug: 'f96', merged: false },
    ]);
  });

  it('lists the runs that wait for a backlog task and for a subtask alike', async () => {
    const chips = chipsFor([merged, mine, after], {}, { 1: [3, 4] });
    expect((await chips(merged)).neededBy).toEqual([
      { key: 'f121-key', slug: 'f121', merged: false },
      { key: 'f130-key', slug: 'f130', merged: false },
    ]);
    const subtask = task(5, 'part-b');
    const part = task(6, 'part-a');
    expect((await chipsFor([subtask, part], {}, { 6: [5] })(part)).neededBy).toEqual([
      { key: 'part-b-key', slug: 'part-b', merged: false },
    ]);
  });

  it('gives a run with no dependencies two empty lists', async () => {
    expect(await chipsFor([mine], {}, {})(mine)).toEqual({ dependsOn: [], neededBy: [] });
  });
});
