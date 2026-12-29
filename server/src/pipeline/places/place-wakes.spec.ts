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
import { dueEpic } from './place-epics.spec-helpers';
import { epicSource, type PlaceOffer } from './place-line';
import { haltSignal, runInHaltScope } from '../../core/runtime/halt-scope';
import { StepStopped } from '../../agent/run/step-stopped';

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
    woken: Woken[];
    handOuts: string[];
    wokenUnder: (AbortSignal | undefined)[];
  }) => Promise<void>,
): Promise<void> {
  const db = await repositoryDatabase({ RUNS_PARALLEL: 1 });
  const runs = db.app.get(RunRepository);
  const keeper = new PlaceKeeper(runs, db.config);
  const hub = new LiveHub();
  const woken: Woken[] = [];
  const wokenUnder: (AbortSignal | undefined)[] = [];
  const port = {
    resumeParent: (run: RunEntity, idempotencyKey: string) => {
      woken.push({ key: run.key, idempotencyKey });
      wokenUnder.push(haltSignal());
      return Promise.resolve();
    },
  } as unknown as SubtaskPort;
  const wakes = new PlaceWakes(keeper, port, runs, hub);
  const handOuts: string[] = [];
  keeper.onKept((kept) => handOuts.push(kept.handOutId));
  try {
    await body({ db, hub, keeper, woken, handOuts, wokenUnder });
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
  await dueEpic(db, 'e');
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

  it('wakes the epic outside the halt of the step whose change frees the place', async () => {
    await withWakes(async ({ db, hub, keeper, woken, wokenUnder }) => {
      await epicWaitingForPlace(db, keeper);
      const halt = new AbortController();
      halt.abort(new StepStopped());

      await runInHaltScope(halt.signal, async () => {
        await update(db, 'busy', { currentStep: 'pipeline' });
        hub.changed({ kind: 'run', key: 'busy', columns: ['currentStep'] });
      });
      await backgroundWork.settled();

      expect(woken).toHaveLength(1);
      expect(wokenUnder).toEqual([undefined]);
    });
  });

  it('wakes the epic outside the halt of the step that makes a hand-out directly', async () => {
    await withWakes(async ({ db, keeper, woken, wokenUnder }) => {
      await epicWaitingForPlace(db, keeper);
      await update(db, 'busy', { currentStep: 'pipeline' });
      const halt = new AbortController();
      halt.abort(new StepStopped());

      await runInHaltScope(halt.signal, () => keeper.handOut(new Set(['busy'])));
      await backgroundWork.settled();

      expect(woken).toHaveLength(1);
      expect(wokenUnder).toEqual([undefined]);
    });
  });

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
});
