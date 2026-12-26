import { DataSource } from 'typeorm';
import { backgroundWork } from '../../core/runtime/background-work';
import { flushPromises, gate } from '../../core/runtime/background-work.spec-helpers';
import { meterDatabase } from '../../api/database-meter.spec-helpers';
import { AgentCallRepository } from '../agent-calls/agent-call.repository';
import { seedCall } from '../agent-calls/agent-call.spec-helpers';
import { repositoryDatabase } from '../repository.spec-helpers';
import { DocumentRepository } from '../documents/document.repository';
import { RunEntity } from '../runs/run.entity';
import { RunRepository } from '../runs/run.repository';
import { readFinalFigures } from './final-figures';
import { RunWaitEntity } from '../waits/run-wait.entity';
import { FinalFiguresStore } from './final-figures.store';
import { markDone, seedFinishedRun, seedUnfinishedRun } from './final-figures.spec-helpers';

async function withDatabase(body: (db: Awaited<ReturnType<typeof repositoryDatabase>>) => Promise<void>) {
  const db = await repositoryDatabase();
  try {
    await body(db);
  } finally {
    await db.app.get(FinalFiguresStore).onModuleDestroy();
    await db.close();
  }
}

const FIRST_REQUEST = 'https://host/web/-/merge_requests/4';

const rowOf = (db: Awaited<ReturnType<typeof repositoryDatabase>>, key: string) =>
  db.app.get(DataSource).getRepository(RunEntity).findOneByOrFail({ key });

/** A merge request document newer than the one `seedFinishedRun` writes: working the figures out again would show it. */
const putNewerMergeRequest = async (db: Awaited<ReturnType<typeof repositoryDatabase>>, key: string) =>
  db.app
    .get(DocumentRepository)
    .putDocument(
      await rowOf(db, key),
      'merge_request',
      'project: web\niid: 5\nurl: https://host/web/-/merge_requests/5\ndraft: false\n',
    );

describe('FinalFiguresStore', () => {
  it('works out the figures of a done run from its rows, and stores the same on its row', async () => {
    await withDatabase(async (db) => {
      await seedFinishedRun(db, 'done-1', 3);
      const run = await rowOf(db, 'done-1');
      const store = db.app.get(FinalFiguresStore);

      const figures = (await store.of([run])).get('done-1');

      expect(figures).toEqual({
        elapsedMs: Date.parse(run.doneAt as string) - Date.parse(run.createdAt),
        mergeRequests: ['https://host/web/-/merge_requests/4'],
        steps: [
          { step: 'implement', enteredAt: '2026-01-01T02:00:00.000Z', lastFinishedAt: '2026-01-01T02:10:00.000Z' },
          { step: 'review', enteredAt: '2026-01-01T02:10:00.000Z', lastFinishedAt: '2026-01-01T02:20:00.000Z' },
        ],
        waits: [{ from: '2026-01-01T02:11:00.000Z', to: '2026-01-01T02:12:00.000Z' }],
      });
      expect(readFinalFigures(await rowOf(db, 'done-1'))).toEqual(figures);

      // Not awaited: the register waits for the figures the call queued and stores them on the row.
      const later = await seedFinishedRun(db, 'done-2', 5);
      void store.of([later]);
      await backgroundWork.settled();
      expect(readFinalFigures(await rowOf(db, 'done-2'))).not.toBeNull();
    });
  });

  it('a new row has no usd, durationMs or returns, and reads no call or loop row', async () => {
    await withDatabase(async (db) => {
      await seedFinishedRun(db, 'done-1', 3);
      await db.app
        .get(DataSource)
        .getRepository(RunEntity)
        .update({ key: 'done-1' }, { spentUsd: 7.5, activeMs: 4_000, returns: 6 });
      const run = await rowOf(db, 'done-1');
      const meter = meterDatabase(db.app.get(DataSource));

      const { result, sources } = await meter.measure(() => db.app.get(FinalFiguresStore).of([run]));

      const stored = readFinalFigures(await rowOf(db, 'done-1'));
      for (const figures of [result.get('done-1'), stored]) {
        for (const field of ['usd', 'durationMs', 'returns']) expect(figures).not.toHaveProperty(field);
      }
      expect(sources.filter((source) => /agent_exchanges|loop_events/.test(source))).toEqual([]);
    });
  });

  it('returns a row stored before as it is, with the three it holds', async () => {
    await withDatabase(async (db) => {
      await seedFinishedRun(db, 'done-1', 3);
      const old = { usd: 9, elapsedMs: 5, durationMs: 6, returns: 2, mergeRequests: [], steps: [], waits: [] };
      await db.app
        .get(DataSource)
        .getRepository(RunEntity)
        .update({ key: 'done-1' }, { finalFigures: JSON.stringify(old) });

      expect((await db.app.get(FinalFiguresStore).of([await rowOf(db, 'done-1')])).get('done-1')).toEqual(old);
    });
  });

  it('reads the stored figures and works nothing out again, even for a copy read before they were stored', async () => {
    await withDatabase(async (db) => {
      const stale = await seedFinishedRun(db, 'done-1', 3);
      const store = db.app.get(FinalFiguresStore);
      await store.of([stale]);
      await putNewerMergeRequest(db, 'done-1');

      expect((await store.of([await rowOf(db, 'done-1')])).get('done-1')?.mergeRequests).toEqual([FIRST_REQUEST]);
      expect((await store.of([stale])).get('done-1')?.mergeRequests).toEqual([FIRST_REQUEST]);
    });
  });

  it('gives a run that is not done none and writes nothing', async () => {
    await withDatabase(async (db) => {
      const open = await db.app.get(RunRepository).openWaiting('open-1', '/t');
      await seedCall(db.app.get(AgentCallRepository), { runKey: 'open-1', usd: 1 });

      expect((await db.app.get(FinalFiguresStore).of([open])).size).toBe(0);
      expect((await rowOf(db, 'open-1')).finalFigures).toBeNull();
    });
  });

  it('tells its listeners each change of a run it is told of, with the figures of a done run and none for a run that is not done', async () => {
    await withDatabase(async (db) => {
      const store = db.app.get(FinalFiguresStore);
      const heard: [string, string | null][] = [];
      store.onRunSeen((run, figures) => heard.push([run.key, figures?.mergeRequests[0] ?? null]));
      const run = await seedFinishedRun(db, 'done-1', 3);
      const open = await db.app.get(RunRepository).openWaiting('open-1', '/t');
      await backgroundWork.settled();
      heard.length = 0;

      await store.seen(run);
      expect(heard).toEqual([['done-1', FIRST_REQUEST]]);

      // The wait log hears the new document as a change of the run and tells the listeners itself; let it finish first.
      await putNewerMergeRequest(db, 'done-1');
      await backgroundWork.settled();
      heard.length = 0;
      await store.seen(run);
      await store.seen(open);

      expect(heard).toEqual([
        ['done-1', FIRST_REQUEST],
        ['open-1', null],
      ]);
    });
  });

  it('stores nothing for a run that left done after its copy was read', async () => {
    await withDatabase(async (db) => {
      const run = await seedFinishedRun(db, 'done-1', 3);
      await db.app.get(DataSource).getRepository(RunEntity).update({ key: 'done-1' }, { status: 'running' });

      expect((await db.app.get(FinalFiguresStore).of([run])).size).toBe(0);
      expect((await rowOf(db, 'done-1')).finalFigures).toBeNull();
    });
  });

  it('gives a done run whose wait is still open its figures and stores none, and stores them with the closed wait once it is closed', async () => {
    await withDatabase(async (db) => {
      const run = await seedFinishedRun(db, 'done-1', 3);
      const store = db.app.get(FinalFiguresStore);
      const waits = db.app.get(DataSource).getRepository(RunWaitEntity);
      const open = await waits.save({
        runId: run.id,
        kind: 'person',
        code: 'NEEDS_ANSWERS',
        startedAt: '2026-01-01T04:00:00.000Z',
        endedAt: null,
      });

      const early = (await store.of([run])).get('done-1');

      expect(early?.waits.at(-1)).toEqual({ from: '2026-01-01T04:00:00.000Z', to: null });
      expect((await rowOf(db, 'done-1')).finalFigures).toBeNull();

      await waits.update({ id: open.id }, { endedAt: '2026-01-01T04:30:00.000Z' });
      const late = (await store.of([run])).get('done-1');

      expect(late?.waits.at(-1)).toEqual({ from: '2026-01-01T04:00:00.000Z', to: '2026-01-01T04:30:00.000Z' });
      expect(late?.waits.every((wait) => wait.to !== null)).toBe(true);
      expect(readFinalFigures(await rowOf(db, 'done-1'))).toEqual(late);
    });
  });

  it('its close waits for figures that RunWaitLog asks for after the close began, and stores them', async () => {
    await withDatabase(async (db) => {
      const run = await seedFinishedRun(db, 'done-1', 3);
      const store = db.app.get(FinalFiguresStore);
      const waitLog = backgroundWork.owner('RunWaitLog');
      const asked = gate();
      const answer = waitLog.track(asked.passed.then(() => store.of([run])));
      let closed = false;
      const closing = store.onModuleDestroy().then(() => {
        closed = true;
      });
      try {
        await flushPromises();
        expect(closed).toBe(false);
      } finally {
        asked.open();
      }
      await closing;
      await answer;
      expect(readFinalFigures(await rowOf(db, 'done-1'))).not.toBeNull();
    });
  });

  it('refuses figures asked for after its close has returned, and stores nothing', async () => {
    await withDatabase(async (db) => {
      // The seeding's background work reads the run later; it ends before the run is done, so it stores nothing.
      await seedUnfinishedRun(db, 'done-1', 3);
      await backgroundWork.settled();
      const run = await markDone(db, 'done-1');
      const store = db.app.get(FinalFiguresStore);
      await store.onModuleDestroy();

      await expect(store.of([run])).rejects.toThrow('FinalFiguresStore is closed');

      expect((await rowOf(db, 'done-1')).finalFigures).toBeNull();
    });
  });
});
