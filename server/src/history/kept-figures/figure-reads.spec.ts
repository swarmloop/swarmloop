import { DataSource } from 'typeorm';
import { localDay } from '../../api/done-lately/local-day';
import { localHour } from '../../api/stats/counting';
import { RunEntity } from '../entities';
import { repositoryDatabase } from '../repository.spec-helpers';
import { FigureReads } from './figure-reads';
import {
  addChatSpend,
  addToParent,
  addToQuarter,
  addToTotals,
  NO_SPLIT,
  PLANNER_STEP,
  quarterOf,
} from './figure-writes';

/** Times on both sides of 18:30 UTC (the local midnight at +5:30) and of midnight UTC, on three days. */
const TIMES = [
  '2026-11-04T18:14:59.000Z',
  '2026-11-04T18:15:00.000Z',
  '2026-11-04T18:30:00.000Z',
  '2026-11-04T18:44:59.000Z',
  '2026-11-04T23:50:00.000Z',
  '2026-11-05T00:00:00.000Z',
  '2026-11-05T00:20:00.000Z',
  '2026-11-05T18:29:59.000Z',
  '2026-11-05T18:30:00.000Z',
  '2026-11-05T23:59:00.000Z',
  '2026-11-06T00:15:00.000Z',
  '2026-11-06T18:40:00.000Z',
];

async function database() {
  const db = await repositoryDatabase();
  const data = db.app.get(DataSource);
  await data.transaction(async (manager) => {
    for (const at of TIMES) await addToQuarter(manager, at, { ...NO_SPLIT, step: at }, { usd: 1, visits: 1 });
  });
  return { db, data, reads: db.app.get(FigureReads) };
}

describe('FigureReads.quarters', () => {
  it.each([-330, -345, 60, 0])(
    'gives each row the local day and hour of its start at an offset of %i minutes',
    async (tzOffset) => {
      const { db, reads } = await database();
      try {
        for (const [unit, keyOf] of [
          ['day', localDay],
          ['hour', localHour],
        ] as const) {
          const found = await reads.quarters({ from: '2026-11-03', to: '2026-11-08', tzOffset, unit });

          expect(found).toHaveLength(TIMES.length);
          for (const row of found) expect(row.key).toBe(keyOf(row.at, tzOffset));
        }
      } finally {
        await db.close();
      }
    },
  );

  it.each([-330, -345, 60, 0])(
    'keeps exactly the rows of the local days asked at an offset of %i minutes',
    async (tzOffset) => {
      const { db, reads } = await database();
      try {
        const range = { from: '2026-11-05', to: '2026-11-05', tzOffset, unit: 'day' } as const;

        const found = await reads.quarters(range);

        const wanted = TIMES.map(quarterOf).filter((at) => localDay(at, tzOffset) === '2026-11-05');
        expect(wanted.length).toBeGreaterThan(0);
        expect(found.map((row) => row.at)).toEqual(wanted);
      } finally {
        await db.close();
      }
    },
  );

  it('reads a row with its split and its figures', async () => {
    const { db, data, reads } = await database();
    try {
      const split = { backlogId: 2, milestoneId: 5, step: 'plan', runtime: 'claude', model: 'm', effort: 'high' };
      await data.transaction((manager) =>
        addToQuarter(manager, '2026-11-07T10:00:00.000Z', split, { usd: 0.25, tokensIn: 7, returns: { review: 2 } }),
      );

      const found = await reads.quarters({ from: '2026-11-07', to: '2026-11-07', tzOffset: 0, unit: 'hour' });

      expect(found).toEqual([
        expect.objectContaining({
          ...split,
          key: '2026-11-07T10',
          at: '2026-11-07T10:00:00.000Z',
          usd: 0.25,
          tokensIn: 7,
          visits: 0,
          returns: { review: 2 },
          limits: {},
        }),
      ]);
    } finally {
      await db.close();
    }
  });
});

describe('FigureReads totals, chat spend and run rows', () => {
  it('give what was added', async () => {
    const { db, data, reads } = await database();
    try {
      const old = { key: 'old', status: 'done', currentStep: 'done', runtime: 'claude', codeHost: '' };
      const [parent, recent] = await data.getRepository(RunEntity).save([
        {
          ...old,
          key: 'parent',
          createdAt: '2026-10-01T00:00:00.000Z',
          updatedAt: '2026-10-01T00:00:00.000Z',
          doneAt: '2026-11-05T00:00:00.000Z',
        },
        { ...old, key: 'recent', createdAt: '2026-11-05T00:00:00.000Z', updatedAt: '2026-11-05T00:00:00.000Z' },
      ]);
      await data
        .getRepository(RunEntity)
        .save({ ...old, key: 'ancient', createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-01T00:00:00.000Z' });
      await data.transaction(async (manager) => {
        await addToTotals(manager, ['all', 'backlog:1'], { taskUsd: 2, merged: 1 });
        await addToParent(manager, parent.id, { usd: 1.5, tokens: 3, returns: 1, activeMs: 40 });
        await addChatSpend(manager, 'chat-1', 0.75);
      });

      await expect(reads.totals(['backlog:1', 'milestone:9'])).resolves.toEqual([
        expect.objectContaining({ scope: 'backlog:1', taskUsd: 2, merged: 1, plannerUsd: 0, priciestEpicKey: null }),
      ]);
      await expect(reads.totals([])).resolves.toEqual([]);
      await expect(reads.chatSpend('chat-1')).resolves.toBe(0.75);
      await expect(reads.chatSpend('none')).resolves.toBe(0);
      const since = await reads.runRows('2026-11-01T00:00:00.000Z');
      expect(since.map((row) => row.key)).toEqual(['parent', 'recent']);
      expect(since[0]).toMatchObject({
        id: parent.id,
        subtasksUsd: 1.5,
        subtasksTokens: 3,
        subtasksReturns: 1,
        subtasksActiveMs: 40,
        requirementsMet: null,
      });
      expect(since[1]).toMatchObject({ id: recent.id, spentUsd: 0 });
      await expect(reads.runRows(null)).resolves.toHaveLength(3);
    } finally {
      await db.close();
    }
  });
});

describe('FigureReads run rows of a backlog', () => {
  const base = { status: 'done', currentStep: 'done', runtime: 'claude', codeHost: '' };
  const at = (day: string) => ({ createdAt: `${day}T00:00:00.000Z`, updatedAt: `${day}T00:00:00.000Z` });

  async function seeded() {
    const { db, data, reads } = await database();
    const [epic] = await data.getRepository(RunEntity).save([
      { ...base, key: 'epic', ...at('2026-10-01'), doneAt: '2026-11-05T00:00:00.000Z', backlogId: 1, milestoneId: 7 },
      { ...base, key: 'early-sub', ...at('2026-10-02'), parentRunId: 1, backlogId: null, milestoneId: null },
      { ...base, key: 'elsewhere', ...at('2026-11-05'), backlogId: 2, milestoneId: null },
    ]);
    await data.getRepository(RunEntity).save({ ...base, key: 'late-sub', ...at('2026-11-06'), parentRunId: epic.id });
    return { db, data, reads, epic };
  }

  it('gives a subtask its epic backlog and milestone, and lists the subtasks of an epic done in the range', async () => {
    const { db, reads, epic } = await seeded();
    try {
      const found = await reads.runRows('2026-11-01T00:00:00.000Z');

      expect(found.map((row) => row.key)).toEqual(['epic', 'early-sub', 'elsewhere', 'late-sub']);
      expect(found.find((row) => row.key === 'early-sub')).toMatchObject({
        parentRunId: epic.id,
        backlogId: 1,
        milestoneId: 7,
        status: 'done',
        planned: 0,
      });
    } finally {
      await db.close();
    }
  });

  it('leaves the runs of other backlogs out and maps run keys to their backlogs', async () => {
    const { db, reads } = await seeded();
    try {
      const found = await reads.runRows(null, { backlogIds: [2] });

      expect(found.map((row) => row.key)).toEqual(['elsewhere']);
      await expect(reads.runRows(null, { backlogIds: [] })).resolves.toEqual([]);
      await expect(reads.backlogsOfRuns(['late-sub', 'epic', 'elsewhere', 'unknown'])).resolves.toEqual([1, 2]);
      await expect(reads.backlogsOfRuns([])).resolves.toEqual([]);
      await expect(reads.backlogsOfRuns(['unknown'])).resolves.toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('gives the first run and planner times and limits the quarter rows to the backlogs asked', async () => {
    const { db, data, reads } = await seeded();
    try {
      await data.transaction(async (manager) => {
        await addToQuarter(manager, '2026-11-07T10:00:00.000Z', { ...NO_SPLIT, backlogId: 1 }, { usd: 1 });
        await addToQuarter(manager, '2026-11-07T10:00:00.000Z', { ...NO_SPLIT, backlogId: 2 }, { usd: 2 });
      });
      const range = { from: '2026-11-07', to: '2026-11-07', tzOffset: 0, unit: 'day' } as const;

      await expect(reads.firstTimes()).resolves.toEqual({ firstRunAt: '2026-10-01T00:00:00.000Z', plannerAt: null });
      await data.transaction((manager) =>
        addToQuarter(manager, '2026-11-02T10:20:00.000Z', { ...NO_SPLIT, step: PLANNER_STEP }, { usd: 1 }),
      );
      await expect(reads.firstTimes()).resolves.toMatchObject({ plannerAt: '2026-11-02T10:15:00.000Z' });
      expect((await reads.quarters({ ...range, backlogIds: [2] })).map((row) => row.usd)).toEqual([2]);
      expect(await reads.quarters({ ...range, backlogIds: [] })).toEqual([]);
      expect(await reads.quarters(range)).toHaveLength(2);
    } finally {
      await db.close();
    }
  });
});
