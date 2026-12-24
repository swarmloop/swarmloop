import { Global, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { AppConfig } from '../../config/env/env';
import { Clock } from '../../core/clock';
import { LiveModule } from '../../live/live.module';
import { localDay } from '../../api/done-lately/local-day';
import { localHour } from '../../api/stats/counting';
import { RunEntity } from '../entities';
import { HistoryModule } from '../history.module';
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
      await data.query(`UPDATE runs SET runtimes = '["claude","codex"]' WHERE id = $1`, [parent.id]);
      expect((await reads.runRows(null)).map((row) => row.runtimes)).toEqual([['claude', 'codex'], [], []]);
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

  it('marks a planned run: waiting with the reason NOT_STARTED, and no other run', async () => {
    const { db, data, reads } = await seeded();
    try {
      const reason = JSON.stringify({ code: 'NOT_STARTED', message: 'Waits for f95', on: 'backlog' });
      await data.getRepository(RunEntity).save([
        { ...base, key: 'planned', ...at('2026-11-05'), status: 'waiting', state: 'waiting', stateReason: reason },
        { ...base, key: 'waiting', ...at('2026-11-05'), status: 'waiting', state: 'waiting', stateReason: null },
      ]);

      const found = await reads.runRows(null, { keys: ['planned', 'waiting', 'elsewhere'] });

      expect(found.map((row) => [row.key, row.planned])).toEqual([
        ['elsewhere', 0],
        ['planned', 1],
        ['waiting', 0],
      ]);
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

  it('reads every quarter row from the first day on when no last day is given, and all of them when no first day is', async () => {
    const { db, data, reads } = await seeded();
    try {
      await data.transaction(async (manager) => {
        await addToQuarter(manager, '2026-11-07T10:00:00.000Z', NO_SPLIT, { usd: 1 });
        await addToQuarter(manager, '2027-03-01T10:00:00.000Z', NO_SPLIT, { usd: 2 });
      });

      const bounded = await reads.quarters({ from: '2026-11-07', to: '2026-11-07', tzOffset: 0, unit: 'day' });
      const open = await reads.quarters({ from: '2026-11-07', tzOffset: 0, unit: 'day' });

      const everything = await reads.quarters({ tzOffset: 0, unit: 'day' });

      expect(bounded.map((row) => row.usd)).toEqual([1]);
      expect(everything.length).toBeGreaterThan(open.length);
      expect(everything.slice(-2).map((row) => row.usd)).toEqual([1, 2]);
      expect(open.map((row) => [row.key, row.usd])).toEqual([
        ['2026-11-07', 1],
        ['2027-03-01', 2],
      ]);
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

describe('FigureReads held days', () => {
  const range = { from: '2026-11-04', to: '2026-11-06', tzOffset: 0, unit: 'day' } as const;
  const usd = (found: { usd: number }[]) => found.reduce((sum, row) => sum + row.usd, 0);

  /** A database whose clock is past its quarters, so every day of TIMES has ended. */
  async function ended() {
    const made = await database();
    made.db.clock.advance(Date.UTC(2026, 11, 1) - Date.UTC(2026, 0, 1));
    return made;
  }

  /** A raw change that bypasses the writer, so only a read of the table shows it. */
  const bump = (data: DataSource) => data.query('UPDATE figure_quarters SET usd = usd + 5');

  /** Runs `read` against an app started just now on the same database: a restart that holds nothing. */
  async function afterRestart<T>(
    db: Awaited<ReturnType<typeof repositoryDatabase>>,
    read: (fresh: FigureReads) => Promise<T>,
  ): Promise<T> {
    @Global()
    @Module({
      providers: [
        { provide: AppConfig, useValue: db.config },
        { provide: Clock, useValue: db.clock },
      ],
      exports: [AppConfig, Clock],
    })
    class RestartConfigModule {}

    const app = await Test.createTestingModule({ imports: [RestartConfigModule, LiveModule, HistoryModule] }).compile();
    try {
      return await read(app.get(FigureReads));
    } finally {
      await app.close();
    }
  }

  it('sums an ended day by split, holds it, and reads it again after a restart', async () => {
    const { db, data, reads } = await ended();
    try {
      const split = { ...NO_SPLIT, backlogId: 3, step: 'plan' };
      await data.transaction(async (manager) => {
        await addToQuarter(manager, '2026-11-05T10:00:00.000Z', split, { usd: 1, returns: { review: 1, ci: 2 } });
        await addToQuarter(manager, '2026-11-05T10:15:00.000Z', split, { usd: 2, returns: { review: -1, ci: 1 } });
      });

      const first = await reads.quarters(range);
      const restarted = await afterRestart(db, (fresh) => fresh.quarters(range));
      await bump(data);

      expect(first.filter((row) => row.step === 'plan')).toEqual([
        expect.objectContaining({ key: '2026-11-05', at: '2026-11-05T00:00:00.000Z', usd: 3, returns: { ci: 3 } }),
      ]);
      expect(restarted).toEqual(first);
      expect(await reads.quarters(range)).toEqual(first);
      expect(usd(await afterRestart(db, (fresh) => fresh.quarters(range)))).toBe(usd(first) + 5 * (TIMES.length + 2));
    } finally {
      await db.close();
    }
  });

  it('reads today and the days it does not hold from the database', async () => {
    const { db, data, reads } = await ended();
    try {
      db.clock.advance(Date.UTC(2026, 10, 5, 12) - db.clock.now());
      const wanted = { tzOffset: 0, unit: 'day' } as const;
      const before = await reads.quarters({ ...wanted, from: '2026-11-04', to: '2026-11-04' });
      await bump(data);

      const after = await reads.quarters({ ...wanted, from: '2026-11-04', to: '2026-11-06' });

      expect(after.filter((row) => row.key === '2026-11-04').map((row) => row.usd)).toEqual(
        before.map((row) => row.usd),
      );
      expect(after.filter((row) => row.key !== '2026-11-04').every((row) => row.usd > 5)).toBe(true);
      expect(after.filter((row) => row.key === '2026-11-05').map((row) => row.at)).toEqual(
        TIMES.map(quarterOf).filter((at) => at.startsWith('2026-11-05')),
      );
    } finally {
      await db.close();
    }
  });

  it('reads one day by the hour from the database whatever is held', async () => {
    const { db, data, reads } = await ended();
    try {
      await reads.quarters(range);
      await bump(data);

      const hours = await reads.quarters({ ...range, unit: 'hour' });

      expect(hours).toHaveLength(TIMES.length);
      for (const row of hours) expect(row).toMatchObject({ key: localHour(row.at, 0), usd: 6 });
    } finally {
      await db.close();
    }
  });

  it.each([-60, -345])(
    'drops the days a write touches for a viewer at %i minutes and for the other',
    async (touched) => {
      const { db, data, reads } = await ended();
      try {
        const wide = { from: '2026-11-03', to: '2026-11-07', unit: 'day' } as const;
        for (const tzOffset of [-60, -345]) await reads.quarters({ ...wide, tzOffset });

        // 18:30 UTC is 19:30 on the 4th at +1:00 and 00:15 on the 5th at +5:45.
        await data.transaction((manager) => addToQuarter(manager, '2026-11-04T18:30:00.000Z', NO_SPLIT, { usd: 10 }));

        for (const tzOffset of [touched, touched === -60 ? -345 : -60]) {
          const found = await reads.quarters({ ...wide, tzOffset });
          expect(found).toEqual(await afterRestart(db, (fresh) => fresh.quarters({ ...wide, tzOffset })));
          expect(usd(found)).toBe(TIMES.length + 10);
        }
      } finally {
        await db.close();
      }
    },
  );

  it('holds no old sum when a read comes in the middle of a transaction that adds to a held day', async () => {
    const { db, data, reads } = await ended();
    try {
      const before = usd(await reads.quarters(range));
      let middle = 0;

      await data.transaction(async (manager) => {
        await addToQuarter(manager, '2026-11-05T10:00:00.000Z', NO_SPLIT, { usd: 10 });
        middle = usd(await reads.quarters(range));
      });

      expect(middle).toBe(before);
      expect(usd(await reads.quarters(range))).toBe(before + 10);
    } finally {
      await db.close();
    }
  });

  it('keeps the held day when the transaction that wrote to it rolls back', async () => {
    const { db, data, reads } = await ended();
    try {
      const first = await reads.quarters(range);

      await data
        .transaction(async (manager) => {
          await addToQuarter(manager, '2026-11-05T10:00:00.000Z', NO_SPLIT, { usd: 10 });
          throw new Error('rolled back');
        })
        .catch(() => undefined);
      await bump(data);

      expect(await reads.quarters(range)).toEqual(first);
    } finally {
      await db.close();
    }
  });

  it('gives only the backlogs asked from days held for all, as a restart does', async () => {
    const { db, data, reads } = await ended();
    try {
      await data.transaction(async (manager) => {
        await addToQuarter(manager, '2026-11-05T10:00:00.000Z', { ...NO_SPLIT, backlogId: 1 }, { usd: 1 });
        await addToQuarter(manager, '2026-11-05T10:00:00.000Z', { ...NO_SPLIT, backlogId: 2 }, { usd: 2 });
      });
      await reads.quarters(range);

      const found = await reads.quarters({ ...range, backlogIds: [2] });

      expect(found.map((row) => [row.key, row.backlogId, row.usd])).toEqual([['2026-11-05', 2, 2]]);
      expect(found).toEqual(await afterRestart(db, (fresh) => fresh.quarters({ ...range, backlogIds: [2] })));
    } finally {
      await db.close();
    }
  });

  it('starts at the earliest quarter for no first day and for a first day long before it', async () => {
    const { db, reads } = await ended();
    try {
      const open = await reads.quarters({ to: '2026-11-06', tzOffset: 0, unit: 'day' });
      const early = await reads.quarters({ from: '1970-01-01', to: '2026-11-06', tzOffset: 0, unit: 'day' });

      expect(open[0]?.key).toBe('2026-11-04');
      expect(early).toEqual(open);
      expect(early).toEqual(await reads.quarters(range));
      expect(await afterRestart(db, (fresh) => fresh.quarters({ tzOffset: 0, unit: 'day' }))).toEqual(
        await reads.quarters({ tzOffset: 0, unit: 'day' }),
      );
    } finally {
      await db.close();
    }
  });

  it('sees the first quarter written after a read that found none', async () => {
    const db = await repositoryDatabase();
    try {
      db.clock.advance(Date.UTC(2026, 11, 1) - Date.UTC(2026, 0, 1));
      const reads = db.app.get(FigureReads);
      const wanted = { tzOffset: 0, unit: 'day' } as const;
      expect(await reads.quarters(wanted)).toEqual([]);

      await db.app
        .get(DataSource)
        .transaction((manager) => addToQuarter(manager, '2026-11-04T10:00:00.000Z', NO_SPLIT, { usd: 4 }));

      expect((await reads.quarters(wanted)).map((row) => [row.key, row.usd])).toEqual([['2026-11-04', 4]]);
    } finally {
      await db.close();
    }
  });
});
