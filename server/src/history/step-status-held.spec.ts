import type { DataSource } from 'typeorm';
import { RunEntity, StepStatEntity } from './entities';
import { RunRepository } from './runs/run.repository';
import { followRun, settleStaleRunning, storeFinishedVisit } from './step-status';
import { database, openOf, run, visitRow } from './step-status.spec-helpers';

/** A run stored with a status and step, held or let go through the repository as a drive does. */
async function storedRun(data: DataSource, key: string, status: string, currentStep = 'implement'): Promise<RunEntity> {
  return data.getRepository(RunEntity).save(run(key, { status, currentStep }) as RunEntity);
}

/** What a drive registry does: it holds the key, then the repository writes the row, and the reverse on let-go. */
function drivesOf(runs: RunRepository): Pick<RunRepository, 'hold' | 'letGo' | 'markAgain'> {
  const keys = new Set<string>();
  runs.drivenBy(() => [...keys]);
  return {
    markAgain: (run, steps) => runs.markAgain(run, steps),
    hold: async (key) => {
      keys.add(key);
      await runs.hold(key);
    },
    letGo: async (key) => {
      await runs.letGo(key);
      keys.delete(key);
    },
  };
}

describe('step status writer of a run the server holds', () => {
  it.each(['waiting', 'stopped', 'failed'])(
    'reads running from the take of a run stored %s, and the stored status after the let-go',
    async (status) => {
      const { db, data } = await database();
      try {
        const runs = drivesOf(db.app.get(RunRepository));
        const saved = await storedRun(data, `held-${status}`, status);

        await runs.hold(saved.key);
        expect(await openOf(data, saved.id)).toEqual({ implement: 'running' });
        await runs.hold(saved.key);
        await runs.letGo(saved.key);

        expect(await openOf(data, saved.id)).toEqual({ implement: status });
      } finally {
        await db.close();
      }
    },
  );

  it('writes nothing for a done run, for code review or for a reviewer', async () => {
    const { db, data } = await database();
    try {
      const runs = drivesOf(db.app.get(RunRepository));
      const review = await storedRun(data, 'held-review', 'waiting', 'code-review');
      const done = await storedRun(data, 'held-done', 'done', 'done');
      const reviewer = await storedRun(data, 'held-reviewer', 'waiting', 'implement');
      await data
        .getRepository(StepStatEntity)
        .save({ runId: reviewer.id, step: 'code-review-code', status: 'preparing' });

      for (const { key } of [review, done, reviewer]) await runs.hold(key);

      expect(await openOf(data, review.id)).toEqual({});
      expect(await openOf(data, done.id)).toEqual({});
      expect(await openOf(data, reviewer.id)).toEqual({ implement: 'running', 'code-review-code': 'preparing' });
    } finally {
      await db.close();
    }
  });

  it('keeps the current step running through a write that sets it waiting, a visit that waited and a rebase mark', async () => {
    const { db, data } = await database();
    try {
      const runs = drivesOf(db.app.get(RunRepository));
      const saved = await storedRun(data, 'held-writes', 'waiting');
      await storeFinishedVisit(data.getRepository(StepStatEntity), visitRow(saved.id, 'checks', 'done'));
      await runs.hold(saved.key);

      await data.transaction(async (manager) => {
        await followRun(
          manager,
          { status: 'running', currentStep: 'implement', activeAttempt: null },
          { ...saved, status: 'waiting' },
        );
      });
      expect(await openOf(data, saved.id)).toMatchObject({ implement: 'running' });

      await storeFinishedVisit(data.getRepository(StepStatEntity), {
        ...visitRow(saved.id, 'implement', 'interrupted'),
        killReason: 'HOST_UNAVAILABLE',
      });
      expect((await openOf(data, saved.id)).implement).toBe('running');

      await runs.markAgain(saved, ['implement', 'checks']);
      expect(await openOf(data, saved.id)).toMatchObject({ implement: 'running', checks: 'again' });

      await runs.letGo(saved.key);
      expect((await openOf(data, saved.id)).implement).toBe('waiting');
    } finally {
      await db.close();
    }
  });

  it('gives the new step running and leaves no live row on the old one when a held run moves', async () => {
    const { db, data } = await database();
    try {
      const runs = drivesOf(db.app.get(RunRepository));
      const saved = await storedRun(data, 'held-moves', 'waiting', 'implement');
      await runs.hold(saved.key);
      const move = async (from: string, to: string): Promise<void> => {
        await data.getRepository(RunEntity).update(saved.id, { currentStep: to });
        await data.transaction(async (manager) => {
          await followRun(
            manager,
            { status: 'waiting', currentStep: from, activeAttempt: null },
            { ...saved, status: 'waiting', currentStep: to },
          );
        });
      };

      await move('implement', 'checks');
      expect(await openOf(data, saved.id)).toMatchObject({ checks: 'running' });
      expect((await openOf(data, saved.id)).implement).not.toBe('running');

      await move('checks', 'plan');
      const open = await openOf(data, saved.id);
      expect(open.plan).toBe('running');
      expect(open.checks).not.toBe('running');
    } finally {
      await db.close();
    }
  });

  it('sets a running row of a run that is not running to its status after a restart, for no held run', async () => {
    const { db, data } = await database();
    try {
      const runs = drivesOf(db.app.get(RunRepository));
      const stopped = await storedRun(data, 'stale-stopped', 'stopped');
      const held = await storedRun(data, 'stale-held', 'waiting');
      await runs.hold(held.key);
      await data.getRepository(StepStatEntity).save({ runId: stopped.id, step: 'implement', status: 'running' });

      await data.transaction((manager) => settleStaleRunning(manager));
      expect(await openOf(data, stopped.id)).toEqual({ implement: 'stopped' });
      expect(await openOf(data, held.id)).toEqual({ implement: 'running' });
    } finally {
      await db.close();
    }
  });
});
