import { DataSource, type Repository } from 'typeorm';
import { getRepositoryToken } from '@nestjs/typeorm';
import { conditionalRunUpdate, conditionalUpdate } from './conditional-write';
import { RunEntity } from '../entities';
import { repositoryDatabase } from '../repository.spec-helpers';
import { RunRepository } from './run.repository';

describe('conditionalUpdate', () => {
  async function open() {
    const db = await repositoryDatabase();
    const runs = db.app.get<Repository<RunEntity>>(getRepositoryToken(RunEntity));
    const row = await db.app.get(RunRepository).openWaiting('run-1', '/target');
    return { db, runs, row };
  }

  it('writes the changed and the extra columns while the values read still hold', async () => {
    const { db, runs, row } = await open();
    try {
      const written = await conditionalUpdate(runs, row.id, { prompt: 'new' }, () => null, { title: 'T' });
      expect(written).toBe(true);
      expect(await runs.findOneBy({ id: row.id })).toEqual(expect.objectContaining({ prompt: 'new', title: 'T' }));
    } finally {
      await db.close();
    }
  });

  it('writes nothing when a changed column no longer holds the value read', async () => {
    const { db, runs, row } = await open();
    try {
      const written = await conditionalUpdate(runs, row.id, { prompt: 'new' }, () => 'something else', { title: 'T' });
      expect(written).toBe(false);
      expect(await runs.findOneBy({ id: row.id })).toEqual(expect.objectContaining({ prompt: null, title: null }));
    } finally {
      await db.close();
    }
  });

  it('matches a boolean and a JSON column in the form the database stores them', async () => {
    const { db, runs, row } = await open();
    try {
      const read = (column: string) => ({ manual: false, baseTips: null })[column];
      expect(await conditionalUpdate(runs, row.id, { manual: true }, read)).toBe(true);
      expect(await conditionalUpdate(runs, row.id, { manual: false }, read)).toBe(false);
      await runs.update({ id: row.id }, { baseTips: { web: 'a' } });
      const readTips = () => ({ web: 'a' });
      expect(await conditionalUpdate(runs, row.id, { baseTips: { web: 'b' } }, readTips)).toBe(true);
      expect((await runs.findOneBy({ id: row.id }))!.baseTips).toEqual({ web: 'b' });
    } finally {
      await db.close();
    }
  });
});

describe('conditionalRunUpdate', () => {
  const QUARTER = '2026-11-05T10:00:00.000Z';
  const merged = {
    status: 'done',
    state: 'done',
    mergeOutcome: JSON.stringify({ merged: {} }),
    doneAt: '2026-11-05T10:07:00.000Z',
    endedAt: '2026-11-05T10:07:00.000Z',
  };

  async function open() {
    const db = await repositoryDatabase();
    const data = db.app.get(DataSource);
    const row = await db.app.get(RunRepository).openWaiting('run-1', '/target');
    const read = (column: string) => row[column as keyof RunEntity];
    const write = (changed: Partial<RunEntity>, readOf = read) =>
      data.transaction((manager) => conditionalRunUpdate(manager, row, changed, readOf));
    const quarters = () =>
      data.query<Record<string, unknown>[]>('SELECT at, merged, failed, first_try, caught_and_fixed FROM figure_quarters');
    const totals = () => data.query<Record<string, unknown>[]>('SELECT scope, merged, failed FROM figure_totals');
    return { db, write, quarters, totals };
  }

  it('adds a run that becomes done merged to its quarter row and to the all totals once', async () => {
    const { db, write, quarters, totals } = await open();
    try {
      expect(await write(merged)).toBe(true);
      expect(await quarters()).toEqual([
        { at: QUARTER, merged: 1, failed: 0, first_try: 1, caught_and_fixed: 0 },
      ]);
      expect(await totals()).toEqual([{ scope: 'all', merged: 1, failed: 0 }]);
      expect(await write(merged, (column) => merged[column as keyof typeof merged])).toBe(true);
      expect(await totals()).toEqual([{ scope: 'all', merged: 1, failed: 0 }]);
    } finally {
      await db.close();
    }
  });

  it('adds a run that becomes failed', async () => {
    const { db, write, quarters, totals } = await open();
    try {
      expect(await write({ status: 'failed', endedAt: '2026-11-05T10:07:00.000Z' })).toBe(true);
      expect(await quarters()).toEqual([expect.objectContaining({ at: QUARTER, failed: 1, merged: 0 })]);
      expect(await totals()).toEqual([{ scope: 'all', merged: 0, failed: 1 }]);
    } finally {
      await db.close();
    }
  });

  it('adds nothing for a write that leaves the outcome as it was', async () => {
    const { db, write, quarters, totals } = await open();
    try {
      expect(await write({ prompt: 'new' })).toBe(true);
      expect(await quarters()).toEqual([]);
      expect(await totals()).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('adds nothing for a write that lost its condition', async () => {
    const { db, write, quarters, totals } = await open();
    try {
      expect(await write(merged, () => 'something else')).toBe(false);
      expect(await quarters()).toEqual([]);
      expect(await totals()).toEqual([]);
    } finally {
      await db.close();
    }
  });
});
