import { DataSource } from 'typeorm';
import { backgroundWork } from '../../core/runtime/background-work';
import { onOperationEnd } from '../../core/runtime/operation';
import { RunEntity } from '../../history/entities';
import { repositoryDatabase } from '../../history/repository.spec-helpers';
import { RunRepository } from '../../history/runs/run.repository';
import { LiveHub } from '../../live/live.hub';
import type { SubtaskPort } from '../subtasks/port';
import { PlaceKeeper } from './place-keeper';
import { PlaceWakes } from './place-wakes';
import { epicSource, type PlaceOffer } from './place-line';

type Db = Awaited<ReturnType<typeof repositoryDatabase>>;

interface Woken {
  key: string;
  idempotencyKey: string;
}

/** The keeper and the wakes on a real database with one place, and a port that records the epics it is told to wake. */
async function withWakes(
  body: (setup: {
    db: Db;
    hub: LiveHub;
    keeper: PlaceKeeper;
    wakes: PlaceWakes;
    woken: Woken[];
    handOuts: string[];
    due: Set<string>;
  }) => Promise<void>,
): Promise<void> {
  const db = await repositoryDatabase({ RUNS_PARALLEL: 1 });
  const runs = db.app.get(RunRepository);
  const keeper = new PlaceKeeper(runs, db.config);
  const hub = new LiveHub();
  const woken: Woken[] = [];
  const due = new Set<string>();
  const port = {
    resumeParent: (run: RunEntity, idempotencyKey: string) => {
      woken.push({ key: run.key, idempotencyKey });
      return Promise.resolve();
    },
    passDue: (run: RunEntity) => due.has(run.key),
  } as unknown as SubtaskPort;
  const wakes = new PlaceWakes(keeper, port, runs, db.clock, hub);
  const handOuts: string[] = [];
  keeper.onKept((kept) => handOuts.push(kept.handOutId));
  try {
    await body({ db, hub, keeper, wakes, woken, handOuts, due });
  } finally {
    await wakes.onModuleDestroy();
    await keeper.onModuleDestroy();
    await db.close();
  }
}

const update = (db: Db, key: string, columns: Partial<RunEntity>) =>
  db.app.get(DataSource).getRepository(RunEntity).update({ key }, columns);

const offerOf = (key: string): PlaceOffer => ({
  source: epicSource(key),
  turn: 'backlog:1',
  entries: [{ id: 't', position: 1, order: 0, runNow: false }],
});

/** One run holds the only place, and the epic `e` offered a part and got none. */
async function epicWaitingForPlace(db: Db, keeper: PlaceKeeper): Promise<void> {
  await db.app.get(RunRepository).begin('busy', 'implement');
  await db.app.get(RunRepository).openWaiting('e', '/target');
  expect((await keeper.take([offerOf('e')])).get(epicSource('e'))?.places).toBe(0);
}

describe('PlaceWakes', () => {
  it.each([['state'], ['currentStep'], ['stateReason']])(
    'wakes the epic once with a key that names the hand-out when a run change of %s frees a place',
    async (column) => {
      await withWakes(async ({ db, hub, keeper, woken, handOuts }) => {
        await epicWaitingForPlace(db, keeper);

        await update(db, 'busy', { currentStep: 'pipeline' });
        hub.changed({ kind: 'run', key: 'busy', columns: [column] });
        await backgroundWork.settled();

        expect(handOuts).toHaveLength(1);
        expect(woken).toEqual([{ key: 'e', idempotencyKey: `place-e-${handOuts[0]}` }]);
      });
    },
  );

  it('hands out for no change of other columns', async () => {
    await withWakes(async ({ db, hub, keeper, woken }) => {
      await epicWaitingForPlace(db, keeper);

      await update(db, 'busy', { currentStep: 'pipeline' });
      hub.changed({ kind: 'run', key: 'busy', columns: ['title'] });
      hub.changed({ kind: 'document', key: 'busy', document: 'plan' });
      await backgroundWork.settled();

      expect(woken).toEqual([]);
    });
  });

  it('folds the changes that come while a hand-out is queued into one hand-out', async () => {
    await withWakes(async ({ db, hub, keeper }) => {
      await epicWaitingForPlace(db, keeper);
      const passes: string[] = [];
      const stop = onOperationEnd((report) => {
        if (report.kind === 'pass') passes.push(report.name);
      });

      hub.changed({ kind: 'run', key: 'busy', columns: ['state'] });
      hub.changed({ kind: 'run', key: 'other', columns: ['currentStep'] });
      hub.changed({ kind: 'run', key: 'busy', columns: ['state', 'currentStep'] });
      await backgroundWork.settled();
      stop();

      expect(passes).toEqual(['place hand-out']);
    });
  });

  it.each(['stopped', 'failed', 'done'])('drops the places of an epic whose change shows it %s', async (state) => {
    await withWakes(async ({ db, hub, keeper, woken }) => {
      await epicWaitingForPlace(db, keeper);

      await update(db, 'e', { state });
      hub.changed({ kind: 'run', key: 'e', columns: ['state'] });
      await backgroundWork.settled();
      await update(db, 'busy', { currentStep: 'pipeline' });
      hub.changed({ kind: 'run', key: 'busy', columns: ['state'] });
      await backgroundWork.settled();

      expect(woken).toEqual([]);
    });
  });

  it('wakes each epic between passes once at bootstrap, with a key that names the server start', async () => {
    await withWakes(async ({ db, wakes, woken, due }) => {
      for (const key of ['a', 'b', 'c']) {
        await db.app.get(RunRepository).openWaiting(key, '/target');
        await update(db, key, { currentStep: 'implement' });
      }
      due.add('a').add('b');

      await wakes.onApplicationBootstrap();

      const start = db.clock.iso();
      expect([...woken].sort((one, other) => one.key.localeCompare(other.key))).toEqual([
        { key: 'a', idempotencyKey: `place-start-a-${start}` },
        { key: 'b', idempotencyKey: `place-start-b-${start}` },
      ]);
    });
  });
});
