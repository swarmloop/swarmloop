import { DataSource, IsNull, Not } from 'typeorm';
import { repositoryDatabase } from '../repository.spec-helpers';
import { RunEntity } from '../runs/run.entity';
import { RunRepository } from '../runs/run.repository';
import { RunWaitLog } from '../waits/run-wait.log';
import { FinalFiguresBackfill } from './final-figures.backfill';
import { FinalFiguresStore } from './final-figures.store';
import { markDone } from './final-figures.spec-helpers';

type Database = Awaited<ReturnType<typeof repositoryDatabase>>;

/** Only timeouts are faked: the database and the pass go on by the real turns of the event loop. */
const fakeTimeouts = () =>
  jest.useFakeTimers({
    doNotFake: [
      'nextTick',
      'setImmediate',
      'clearImmediate',
      'setInterval',
      'clearInterval',
      'Date',
      'performance',
      'queueMicrotask',
    ],
  });

/** Twenty-five runs that were done before figures were stored: one full batch and a part of the next. */
async function withOldRuns(body: (db: Database, stored: () => Promise<number>) => Promise<void>) {
  const db = await repositoryDatabase();
  try {
    for (let index = 0; index < 25; index++) {
      await db.app.get(RunRepository).openWaiting(`old-${index}`, '/t');
      // The wait log looks at the run once it changed; it must be done before the run is marked done.
      await db.app.get(RunWaitLog).idle();
      await markDone(db, `old-${index}`);
    }
    const stored = () =>
      db.app
        .get(DataSource)
        .getRepository(RunEntity)
        .countBy({ finalFigures: Not(IsNull()) });
    fakeTimeouts();
    await body(db, stored);
  } finally {
    jest.useRealTimers();
    await db.app.get(FinalFiguresStore).onModuleDestroy();
    await db.close();
  }
}

/** Lets the pass run until the count is reached; it waits on the state it drives, never on the clock. */
async function until(count: () => Promise<number>, wanted: number): Promise<void> {
  for (let turns = 0; turns < 10_000 && (await count()) < wanted; turns++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

describe('FinalFiguresBackfill', () => {
  it('stores the first batch at once and the next only after the pause', async () => {
    await withOldRuns(async (db, stored) => {
      const backfill = db.app.get(FinalFiguresBackfill);

      backfill.onApplicationBootstrap();
      await until(stored, 20);
      for (let turns = 0; turns < 50; turns++) await new Promise((resolve) => setImmediate(resolve));
      expect(await stored()).toBe(20);

      jest.advanceTimersByTime(200);
      await until(stored, 25);
      expect(await stored()).toBe(25);
      await backfill.onModuleDestroy();
    });
  });

  it('ends its pass when it is destroyed during the pause, with no further write', async () => {
    await withOldRuns(async (db, stored) => {
      const backfill = db.app.get(FinalFiguresBackfill);

      backfill.onApplicationBootstrap();
      await until(stored, 20);
      await backfill.onModuleDestroy();
      jest.advanceTimersByTime(10_000);

      expect(await stored()).toBe(20);
    });
  });

  it('gives the figures a reader needs from the same store for a run the pass has not reached', async () => {
    await withOldRuns(async (db, stored) => {
      const waiting = (await db.app.get(RunRepository).findRun('old-0')) as RunEntity;

      expect((await db.app.get(FinalFiguresStore).of([waiting])).has('old-0')).toBe(true);
      expect(await stored()).toBe(1);
    });
  });
});
