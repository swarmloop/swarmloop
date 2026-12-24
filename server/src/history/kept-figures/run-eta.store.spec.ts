import { DataSource } from 'typeorm';
import { HELD_BY_PLANNER, TAKES_LONGER, WAITS_FOR_YOU } from '../../contract/views/eta';
import { LiveHub } from '../../live/live.hub';
import { repositoryDatabase } from '../repository.spec-helpers';
import { RunEntity } from '../runs/run.entity';
import { RunRepository } from '../runs/run.repository';
import { RunWaitEntity } from '../waits/run-wait.entity';
import { StepStatEntity } from '../stats/step-stat.entity';
import { RunEtaStore, storedEta } from './run-eta.store';

const T = (minute: number): string => new Date(Date.parse('2026-01-01T00:00:00.000Z') + minute * 60_000).toISOString();

async function setup() {
  const db = await repositoryDatabase();
  const source = db.app.get(DataSource);
  const run = await db.app.get(RunRepository).openWaiting('run-1', '/target');
  await source.getRepository(RunEntity).update({ id: run.id }, { currentStep: 'implement', stepStartedAt: T(30) });
  const store = db.app.get(RunEtaStore);
  const notices: { key: string; columns: readonly string[] }[] = [];
  db.app.get(LiveHub).onChanged((change) => {
    if (change.kind === 'run') notices.push({ key: change.key, columns: change.columns });
  });
  const visit = (step: string, stepStartedAt: string | null, startedAt: string) =>
    source.getRepository(StepStatEntity).insert({
      runId: run.id,
      step,
      attempt: 1,
      startedAt,
      stepStartedAt,
      finishedAt: T(29),
      durationMs: 1,
      status: 'done',
    });
  return { db, source, run, store, notices, visit };
}

describe('RunEtaStore', () => {
  describe('factsOf', () => {
    it('gives the run, its waits and the start of its current visit when it has entered the step once', async () => {
      const { db, source, run, store } = await setup();
      try {
        await source.getRepository(RunWaitEntity).insert({
          runId: run.id,
          kind: 'person',
          code: 'NEEDS_ANSWERS',
          startedAt: T(5),
          endedAt: T(8),
        });

        const facts = await store.factsOf(run.id);

        expect(facts?.run).toMatchObject({ key: 'run-1', currentStep: 'implement', stepStartedAt: T(30), eta: null });
        expect(facts?.waits).toEqual([{ from: T(5), to: T(8) }]);
        expect(facts?.enteredAt).toBe(T(30));
      } finally {
        await db.close();
      }
    });

    it('finds the first entry of a step the run came back to', async () => {
      const { db, run, store, visit } = await setup();
      try {
        await visit('implement', T(12), T(10));
        await visit('implement', null, T(20));
        await visit('review', T(1), T(1));

        expect((await store.factsOf(run.id))?.enteredAt).toBe(T(12));
      } finally {
        await db.close();
      }
    });

    it('gives null for a run that is gone', async () => {
      const { db, store } = await setup();
      try {
        expect(await store.factsOf(9999)).toBeNull();
      } finally {
        await db.close();
      }
    });
  });

  describe('keep', () => {
    it('writes the estimate and tells the live side once, and nothing for the same estimate', async () => {
      const { db, run, store, notices } = await setup();
      try {
        const eta = { leftMs: 60_000, doneAt: T(31) };
        notices.length = 0;

        const wrote = await store.keep(run, eta);
        const first = (await store.factsOf(run.id))!;
        const again = await store.keep(first.run, eta);

        expect([wrote, again]).toEqual([true, false]);
        expect(first.run.eta).toBe(JSON.stringify(eta));
        expect(notices).toEqual([{ key: 'run-1', columns: ['eta'] }]);
      } finally {
        await db.close();
      }
    });

    it('writes a timed estimate only once its end moved by a minute', async () => {
      const { db, run, store, notices } = await setup();
      try {
        const eta = { leftMs: 60_000, doneAt: T(31) };
        await store.keep(run, eta);
        notices.length = 0;
        const later = (ms: number) => ({ leftMs: 60_000, doneAt: new Date(Date.parse(eta.doneAt) + ms).toISOString() });

        const near = await store.keep((await store.factsOf(run.id))!.run, later(59_999));
        const row = (await store.factsOf(run.id))!.run.eta;
        const nearEarlier = await store.keep((await store.factsOf(run.id))!.run, later(-59_999));
        const far = await store.keep((await store.factsOf(run.id))!.run, later(60_000));

        expect([near, nearEarlier, far]).toEqual([false, false, true]);
        expect(row).toBe(JSON.stringify(eta));
        expect((await store.factsOf(run.id))!.run.eta).toBe(JSON.stringify(later(60_000)));
        expect(notices).toEqual([{ key: 'run-1', columns: ['eta'] }]);
      } finally {
        await db.close();
      }
    });

    it('writes when the kind of the estimate changes, and nothing when none stays none', async () => {
      const { db, run, store, notices } = await setup();
      try {
        const timed = { leftMs: 60_000, doneAt: T(31) };
        const kept = async (eta: Parameters<typeof store.keep>[1]) =>
          store.keep((await store.factsOf(run.id))!.run, eta);

        const results = [
          await kept(null),
          await kept(timed),
          await kept(TAKES_LONGER),
          await kept(WAITS_FOR_YOU),
          await kept(HELD_BY_PLANNER),
          await kept(null),
          await kept(timed),
          await kept(null),
        ];

        expect(results).toEqual([false, true, true, true, true, true, true, true]);
        expect(notices).toHaveLength(7);
        expect((await store.factsOf(run.id))!.run.eta).toBeNull();
      } finally {
        await db.close();
      }
    });

    it('replaces stored text that cannot be read', async () => {
      const { db, source, run, store } = await setup();
      try {
        await source.getRepository(RunEntity).update({ id: run.id }, { eta: '{not json' });

        const wrote = await store.keep((await store.factsOf(run.id))!.run, null);

        expect(wrote).toBe(true);
        expect((await store.factsOf(run.id))!.run.eta).toBeNull();
      } finally {
        await db.close();
      }
    });

    it('clears the estimate of an ended run with null', async () => {
      const { db, run, store } = await setup();
      try {
        await store.keep(run, WAITS_FOR_YOU);
        await store.keep((await store.factsOf(run.id))!.run, null);

        expect((await store.factsOf(run.id))?.run.eta).toBeNull();
      } finally {
        await db.close();
      }
    });
  });
});

describe('tasksOf', () => {
  it('gives the subtask runs of an epic with what their task is worked out from, and no other run', async () => {
    const { db, run, store } = await setup();
    try {
      const subtasks = db.app.get(RunRepository);
      const task = await subtasks.openSubtask('run-1-a', run.id, 'a');
      await store.keep(task, { leftMs: 60_000, doneAt: T(31) });
      await subtasks.openSubtask('run-1-b', run.id, 'b');
      await subtasks.openWaiting('plain-1', '/t');

      const rows = await store.tasksOf(run.id);

      expect(rows.map(({ key, taskId, eta }) => [key, taskId, eta])).toEqual([
        ['run-1-a', 'a', JSON.stringify({ leftMs: 60_000, doneAt: T(31) })],
        ['run-1-b', 'b', null],
      ]);
      expect(rows[0]).toMatchObject({ state: 'waiting', currentStep: 'requirements', mergeOutcome: null });
    } finally {
      await db.close();
    }
  });
});

describe('storedEta', () => {
  const now = Date.parse(T(10));

  it('counts a stored time down to now', () => {
    const column = JSON.stringify({ leftMs: 30 * 60_000, doneAt: T(30) });
    expect(storedEta(column, now)).toEqual({ leftMs: 20 * 60_000, doneAt: T(30) });
  });

  it('reads an estimate with no time as it is', () => {
    expect(storedEta(JSON.stringify(TAKES_LONGER), now)).toEqual(TAKES_LONGER);
  });

  it('gives none for no column or text that cannot be read', () => {
    expect(storedEta(null, now)).toBeUndefined();
    expect(storedEta('{not json', now)).toBeUndefined();
  });
});
