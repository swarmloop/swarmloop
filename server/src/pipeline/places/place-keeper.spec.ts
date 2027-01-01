import { DataSource } from 'typeorm';
import { inOperation, onOperationEnd } from '../../core/runtime/operation';
import { REASON } from '../../contract/states/run-state';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { handBackStart } from '../../history/backlog/task-rows';
import { RunEntity } from '../../history/entities';
import { repositoryDatabase } from '../../history/repository.spec-helpers';
import { RunRepository } from '../../history/runs/run.repository';
import type { Subtask } from '../../contract/steps/subtask';
import { EpicPlacePort } from './epic-places';
import type { SandboxService } from '../../sandbox/sandbox.service';
import { PlaceKeeper, type KeptPlaces } from './place-keeper';
import { dueEpic, epicWorks } from './place-epics.spec-helpers';
import { epicSource, type PlaceEntry, type PlaceOffer } from './place-line';

type Db = Awaited<ReturnType<typeof repositoryDatabase>>;

async function withKeeper(
  parallel: number | null,
  body: (keeper: PlaceKeeper, db: Db, kept: KeptPlaces[]) => Promise<void>,
  machine?: { cpus: number },
): Promise<void> {
  const db = await repositoryDatabase({ RUNS_PARALLEL: parallel });
  const sandbox = { knownMachine: () => machine } as unknown as SandboxService;
  const keeper = new PlaceKeeper(db.app.get(RunRepository), db.config, sandbox);
  const kept: KeptPlaces[] = [];
  keeper.onKept((one) => kept.push(one));
  try {
    await body(keeper, db, kept);
  } finally {
    await keeper.onModuleDestroy();
    await db.close();
  }
}

/** A run with a step going: it holds a place. */
const holding = (db: Db, key: string) => db.app.get(RunRepository).begin(key, 'implement');

/** The run goes to CI: it holds no place any more. */
const toCi = (db: Db, key: string) =>
  db.app.get(DataSource).getRepository(RunEntity).update({ key }, { currentStep: 'pipeline' });

const entries = (count: number, position = 1): PlaceEntry[] =>
  Array.from({ length: count }, (_, order) => ({ id: `t${order}`, position, order, runNow: false }));

const offer = (source: string, turn: string, count: number, position = 1): PlaceOffer => ({
  source,
  turn,
  entries: entries(count, position),
});

const epic = (key: string, backlogId: number | null, position: number | null, runNow = false) =>
  ({ key, backlogId, position, runNow }) as RunEntity;

const parts = (count: number): Subtask[] => entries(count).map(({ id }) => ({ id }) as Subtask);

describe('PlaceKeeper', () => {
  it.each([
    [undefined, 1],
    [8, 4],
    [3, 1],
    [1, 1],
  ])('with an empty RUNS_PARALLEL and %s CPUs the limit is %i', async (cpus, limit) => {
    await withKeeper(
      null,
      (keeper) => Promise.resolve(expect(keeper.limit()).toBe(limit)),
      cpus ? { cpus } : undefined,
    );
  });

  it('hands out half of Docker CPUs when RUNS_PARALLEL is empty', async () => {
    await withKeeper(
      null,
      async (keeper) => {
        const grant = (await keeper.take([offer('backlog:1', 'backlog:1', 6)])).get('backlog:1');
        expect(grant?.places).toBe(4);
      },
      { cpus: 8 },
    );
  });

  it('keeps a set RUNS_PARALLEL whatever Docker has', async () => {
    await withKeeper(2, (keeper) => Promise.resolve(expect(keeper.limit()).toBe(2)), { cpus: 8 });
  });

  it('keeps no more places than are free for two epics and a backlog that take together', async () => {
    await withKeeper(4, async (keeper, db) => {
      await holding(db, 'busy');
      await dueEpic(db, 'e1');
      await dueEpic(db, 'e2');

      const grants = await Promise.all([
        keeper.take([offer('epic:e1', 'backlog:1', 3)]),
        keeper.take([offer('epic:e2', 'backlog:2', 3)]),
        keeper.take([offer('backlog:3', 'backlog:3', 3)]),
      ]);

      const placed = grants.flatMap((grant) => [...grant.values()]).map((one) => one.places);
      expect(placed.reduce((sum, one) => sum + one, 0)).toBe(3);
      expect(keeper.held()).toBe(4);
    });
  });

  it('holds the place of a run between its steps while the source names it, and hands it out once the source drops it', async () => {
    await withKeeper(1, async (keeper, db, kept) => {
      await db.app.get(RunRepository).openWaiting('between-steps', '/target');
      let driven = ['between-steps'];
      keeper.drivenBy(() => driven);

      expect((await keeper.take([offer('backlog:1', 'backlog:1', 1)])).get('backlog:1')?.places).toBe(0);
      expect(keeper.held()).toBe(1);

      driven = [];
      await keeper.handOut(new Set(['between-steps']));

      expect(kept.map((one) => one.sources)).toEqual([['backlog:1']]);
      expect(keeper.available('backlog:1')).toBe(1);
    });
  });

  it('gives a kept place to no other source until it is released', async () => {
    await withKeeper(1, async (keeper, db, kept) => {
      await dueEpic(db, 'a');
      await dueEpic(db, 'b');
      expect((await keeper.take([offer('epic:a', 'backlog:1', 1)])).get('epic:a')?.places).toBe(1);
      expect((await keeper.take([offer('epic:b', 'backlog:2', 1)])).get('epic:b')?.places).toBe(0);

      await keeper.handOut(new Set());
      expect(keeper.available('epic:b')).toBe(0);

      await keeper.release('epic:a', 1);
      await keeper.handOut(new Set());

      expect(kept.map((one) => one.sources)).toEqual([['epic:b']]);
      expect(keeper.available('epic:b')).toBe(1);
      expect(keeper.available('epic:a')).toBe(0);
    });
  });

  it('grants the place kept for a source to that source when it takes, while work waits in another turn', async () => {
    await withKeeper(1, async (keeper, db, kept) => {
      await holding(db, 'busy');
      await dueEpic(db, 'a');
      await dueEpic(db, 'b');
      await keeper.take([offer('epic:a', 'backlog:1', 1)]);
      await keeper.take([offer('epic:b', 'backlog:2', 1)]);

      await toCi(db, 'busy');
      await keeper.handOut(new Set(['busy']));
      expect(kept.map((one) => one.sources)).toEqual([['epic:a']]);

      expect((await keeper.take([offer('epic:a', 'backlog:1', 1)])).get('epic:a')).toEqual({ places: 1, held: 1 });
      expect(keeper.available('epic:b')).toBe(0);
      expect(kept).toHaveLength(1);
    });
  });

  it('hands over only the free places beyond those kept for a source that takes again', async () => {
    await withKeeper(4, async (keeper, db) => {
      await holding(db, 'busy');
      expect((await keeper.take([offer('backlog:1', 'backlog:1', 1)])).get('backlog:1')?.places).toBe(1);

      const again = (await keeper.take([offer('backlog:1', 'backlog:1', 5)])).get('backlog:1');

      expect(again).toEqual({ places: 3, held: 4 });
    });
  });

  it('keeps no place for an epic whose pass is not due, and gives it to the next in line', async () => {
    await withKeeper(1, async (keeper, db, kept) => {
      await holding(db, 'busy');
      await dueEpic(db, 'asleep');
      await dueEpic(db, 'awake');
      await keeper.take([offer('epic:asleep', 'backlog:1', 1)]);
      await keeper.take([offer('epic:awake', 'backlog:2', 1)]);
      await epicWorks(db, 'asleep');

      await toCi(db, 'busy');
      await keeper.handOut(new Set(['busy']));

      expect(kept.map((one) => one.sources)).toEqual([['epic:awake']]);
      expect(keeper.standing('epic:asleep')).toBe(true);
    });
  });

  it('counts every place as available before its first hand-out, and the kept count after one', async () => {
    await withKeeper(2, async (keeper) => {
      expect(keeper.available('epic:a')).toBe(2);

      await keeper.take([offer('epic:a', 'backlog:1', 2)]);
      expect(keeper.available('epic:a')).toBe(2);
      expect(keeper.available('epic:b')).toBe(0);
    });
  });

  it('says a source stands in the line while its entries wait, and no more once they are served', async () => {
    await withKeeper(1, async (keeper, db) => {
      await holding(db, 'busy');
      expect(keeper.standing('epic:a')).toBe(false);

      await keeper.take([offer('epic:a', 'backlog:1', 1)]);
      expect(keeper.standing('epic:a')).toBe(true);

      await toCi(db, 'busy');
      await keeper.handOut(new Set());
      expect(keeper.standing('epic:a')).toBe(false);
    });
  });

  it('gives the place when RUNS_PARALLEL is 1 and nothing is held', async () => {
    await withKeeper(1, async (keeper) => {
      const grant = (await keeper.take([offer('epic:a', 'backlog:1', 2)])).get('epic:a');

      expect(grant).toEqual({ places: 1, held: 1 });
    });
  });

  it('counts a run outside a backlog that holds a place', async () => {
    await withKeeper(2, async (keeper, db) => {
      await holding(db, 'outside');

      const grant = (await keeper.take([offer('epic:a', 'backlog:1', 3)])).get('epic:a');

      expect(grant?.places).toBe(1);
    });
  });

  it('keeps the entries it could not serve in the line for the hand-out of the next event', async () => {
    await withKeeper(1, async (keeper, db, kept) => {
      await holding(db, 'busy');
      await dueEpic(db, 'a');
      expect((await keeper.take([offer('epic:a', 'backlog:1', 1)])).get('epic:a')?.places).toBe(0);

      await toCi(db, 'busy');
      await keeper.handOut(new Set());

      expect(kept.map((one) => one.sources)).toEqual([['epic:a']]);
      expect(keeper.available('epic:a')).toBe(1);
    });
  });

  it.each(['stopped', 'failed', 'done'])('drops the entries of an epic that is %s', async (state) => {
    await withKeeper(1, async (keeper, db, kept) => {
      await holding(db, 'busy');
      await db.app.get(RunRepository).openWaiting('e', '/target');
      await keeper.take([offer(epicSource('e'), 'backlog:1', 1)]);

      await db.app.get(DataSource).getRepository(RunEntity).update({ key: 'e' }, { state });
      await keeper.handOut(new Set(['e']));
      await toCi(db, 'busy');
      await keeper.handOut(new Set());

      expect(kept).toEqual([]);
    });
  });

  it('gives a piece of work the limit less the places held outside it: its own run and parts are inside, at least 1', async () => {
    await withKeeper(4, async (keeper, db) => {
      const epic = await holding(db, 'epic');
      await holding(db, 'part');
      await db.app.get(DataSource).getRepository(RunEntity).update({ key: 'part' }, { parentRunId: epic.id });
      await holding(db, 'other');
      await keeper.handOut(new Set(['epic', 'part', 'other']));

      expect(keeper.usable(new Set([epic.id]))).toBe(3);

      for (const key of ['a', 'b', 'c']) await holding(db, key);
      await keeper.handOut(new Set(['a', 'b', 'c']));

      expect(keeper.usable(new Set([epic.id]))).toBe(1);
    });
  });

  it('follows the runs that start and end with an empty line: the hand-out of a run change reads the count', async () => {
    await withKeeper(4, async (keeper, db) => {
      await holding(db, 'a');
      await holding(db, 'b');
      expect(keeper.held()).toBe(0);

      await keeper.handOut(new Set(['a', 'b']));
      expect(keeper.held()).toBe(2);

      await toCi(db, 'a');
      await keeper.handOut(new Set(['a']));
      expect(keeper.held()).toBe(1);
    });
  });

  it('drops a queued backlog start from the count when it goes back to its planned wait, and keeps a queued part', async () => {
    await withKeeper(4, async (keeper, db) => {
      const runs = db.app.get(RunRepository);
      const queued = {
        state: 'waiting' as const,
        stateReason: JSON.stringify({ code: REASON.queued, message: 'queued' }),
      };
      const epic = await runs.openWaiting('epic', '/target');
      const table = db.app.get(DataSource).getRepository(RunEntity);
      await runs.openWaiting('task', '/target');
      await table.update({ key: 'task' }, { ...queued, backlogId: 4, taskId: 'task' });
      await runs.openWaiting('part', '/target');
      await table.update({ key: 'part' }, { ...queued, backlogId: 4, parentRunId: epic.id, taskId: 'part' });
      await keeper.handOut(new Set(['task', 'part']));
      expect(keeper.held()).toBe(2);

      await handBackStart(
        (key, apply) => runs.change(key, apply),
        (key, change) => db.app.get(BacklogRepository).noting(key, change),
        'task',
      );
      await keeper.handOut(new Set(['task']));

      expect(keeper.held()).toBe(1);
      expect((await runs.heldPlaces()).length).toBe(1);
    });
  });

  it('holds the count of the places held now through a take, the starts, the release and the end of the runs', async () => {
    await withKeeper(4, async (keeper, db) => {
      const grant = (await keeper.take([offer('epic:a', 'backlog:1', 2)])).get('epic:a');
      expect(grant?.places).toBe(2);

      // The source starts its two runs and gives the places back; nothing waits in the line any more.
      await holding(db, 'x');
      await holding(db, 'y');
      await keeper.release('epic:a', 2);
      await keeper.handOut(new Set(['x', 'y']));
      expect(keeper.held()).toBe(2);

      await db.app.get(DataSource).getRepository(RunEntity).update({ key: 'x' }, { state: 'done' });
      await keeper.handOut(new Set(['x']));
      expect(keeper.held()).toBe(1);

      await toCi(db, 'y');
      await keeper.handOut(new Set(['y']));
      expect(keeper.held()).toBe(0);
    });
  });

  it('counts a kept place only while it fits the limit, as a source that started its run has not released it yet', async () => {
    await withKeeper(2, async (keeper, db) => {
      await holding(db, 'busy');
      await dueEpic(db, 'a');
      expect((await keeper.take([offer('epic:a', 'backlog:1', 1)])).get('epic:a')).toEqual({ places: 1, held: 2 });

      await holding(db, 'started');
      const grant = (await keeper.take([offer('epic:b', 'backlog:2', 1)])).get('epic:b');

      expect(grant).toEqual({ places: 0, held: 2 });
    });
  });

  it('sends no query for a hand-out with an empty line and nothing kept', async () => {
    await withKeeper(4, async (keeper) => {
      const counts: number[] = [];
      const stop = onOperationEnd((report) => counts.push(report.statements.length));

      await inOperation({ kind: 'pass', name: 'place hand-out' }, () => keeper.handOut(new Set()));
      stop();

      expect(counts).toEqual([0]);
    });
  });
});

describe('EpicPlacePort', () => {
  it('serves an epic outside a backlog and a backlog task in turn', async () => {
    await withKeeper(1, async (keeper, db, kept) => {
      const port = new EpicPlacePort(keeper);
      await holding(db, 'busy');
      await dueEpic(db, 'alone');
      await keeper.take([offer('backlog:1', 'backlog:1', 2)]);
      expect((await port.take(epic('alone', null, null), parts(2))).places).toBe(0);

      await toCi(db, 'busy');
      await keeper.handOut(new Set());
      await keeper.release('backlog:1', 1);
      await keeper.handOut(new Set());

      expect(kept.map((one) => one.sources)).toEqual([['backlog:1'], ['epic:alone']]);
    });
  });

  it('serves an epic that a person asked to run now before a backlog task at a lower position', async () => {
    await withKeeper(1, async (keeper, db, kept) => {
      const port = new EpicPlacePort(keeper);
      await holding(db, 'busy');
      await dueEpic(db, 'now');
      await keeper.take([offer('backlog:1', 'backlog:1', 1, 1)]);
      await port.take(epic('now', 1, 5, true), parts(1));

      await toCi(db, 'busy');
      await keeper.handOut(new Set());

      expect(kept.map((one) => one.sources)).toEqual([['epic:now']]);
    });
  });

  it('keeps the places for the epic until it releases them, and tells it how many are available', async () => {
    await withKeeper(4, async (keeper) => {
      const port = new EpicPlacePort(keeper);
      const parent = epic('e', 1, 1);

      expect(await port.take(parent, parts(5))).toEqual({ places: 4, held: 4 });
      expect(port.available(parent)).toBe(4);

      await port.release(parent, 3);
      expect(port.available(parent)).toBe(1);
    });
  });
});
