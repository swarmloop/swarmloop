import type { RunEntity } from '../run.entity';
import { epicsAbove } from './epics-above';

function runsOf(rows: { id: number; parentRunId: number | null }[]) {
  return { findById: async (id: number) => (rows.find((row) => row.id === id) as RunEntity | undefined) ?? null };
}

describe('epicsAbove', () => {
  const rows = [
    { id: 1, parentRunId: null },
    { id: 2, parentRunId: 1 },
    { id: 3, parentRunId: 2 },
  ];

  it('gives the epic of a part', async () => {
    const found = await epicsAbove(runsOf(rows), { parentRunId: 1 });
    expect(found.map((run) => run.id)).toEqual([1]);
  });

  it('gives the nearest epic first for a part of a part', async () => {
    const found = await epicsAbove(runsOf(rows), { parentRunId: 2 });
    expect(found.map((run) => run.id)).toEqual([2, 1]);
  });

  it('gives nothing for a run with no parent', async () => {
    expect(await epicsAbove(runsOf(rows), { parentRunId: null })).toEqual([]);
    expect(await epicsAbove(runsOf(rows), {})).toEqual([]);
  });

  it('stops at a parent that is missing', async () => {
    const found = await epicsAbove(runsOf(rows.slice(1)), { parentRunId: 3 });
    expect(found.map((run) => run.id)).toEqual([3, 2]);
  });

  it('ends when a run is its own parent, or the chain loops back', async () => {
    const own = [{ id: 1, parentRunId: 1 }];
    expect(await epicsAbove(runsOf(own), { id: 1, parentRunId: 1 })).toEqual([]);
    const loop = [
      { id: 1, parentRunId: 2 },
      { id: 2, parentRunId: 1 },
    ];
    const found = await epicsAbove(runsOf(loop), { id: 1, parentRunId: 2 });
    expect(found.map((run) => run.id)).toEqual([2]);
    expect((await epicsAbove(runsOf(loop), { parentRunId: 2 })).map((run) => run.id)).toEqual([2, 1]);
  });
});
