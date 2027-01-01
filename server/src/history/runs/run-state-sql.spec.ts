import { DataSource } from 'typeorm';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { REASON } from '../../contract/states/run-state';
import { CommandRepository } from '../commands/command.repository';
import { repositoryDatabase } from '../repository.spec-helpers';
import { startWaitColumns } from '../run-state';
import { RunEntity } from './run.entity';
import { RunRepository } from './run.repository';

type Db = Awaited<ReturnType<typeof repositoryDatabase>>;

/** A run waiting on `code` with the reason stored the way a state write stores it. */
const waitingOn = (code: string) => ({
  state: 'waiting' as const,
  stateReason: JSON.stringify({ code, message: code }),
});

/** The run `key` made waiting on nothing, then changed to `columns`. */
async function made(db: Db, key: string, columns: Partial<RunEntity> = {}): Promise<RunEntity> {
  const run = await db.app.get(RunRepository).openWaiting(key, '/target');
  if (Object.keys(columns).length > 0) {
    await db.app.get(DataSource).getRepository(RunEntity).update({ id: run.id }, columns);
  }
  return run;
}

describe('RunRepository.heldPlaces', () => {
  it('counts each run that holds a place once', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      expect((await runs.heldPlaces()).length).toBe(0);

      await runs.begin('alone', 'implement');
      expect((await runs.heldPlaces()).length).toBe(1);

      const epic = await made(db, 'epic');
      await runs.begin('part', 'implement');
      await db.app.get(DataSource).getRepository(RunEntity).update({ key: 'part' }, { parentRunId: epic.id });
      expect((await runs.heldPlaces()).length).toBe(2);

      await runs.begin('epic-agent', 'implement', 'agent');
      expect((await runs.heldPlaces()).length).toBe(3);

      await made(db, 'queued', waitingOn(REASON.queued));
      expect((await runs.heldPlaces()).length).toBe(4);

      await runs.begin('start-waits', 'implement');
      const wait = startWaitColumns({ code: REASON.agentPlace, message: 'Waiting for a free agent place' });
      await db.app.get(DataSource).getRepository(RunEntity).update({ key: 'start-waits' }, wait);
      expect((await runs.heldPlaces()).length).toBe(5);
    } finally {
      await db.close();
    }
  });

  it('gives each run that holds a place its id, and the id of the run it is a part of', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      const epic = await made(db, 'epic');
      const part = await runs.begin('part', 'implement');
      await db.app.get(DataSource).getRepository(RunEntity).update({ key: 'part' }, { parentRunId: epic.id });
      const plain = await runs.begin('alone', 'implement');

      const holders = await runs.heldPlaces();

      expect(holders).toHaveLength(2);
      expect(holders).toEqual(
        expect.arrayContaining([
          { id: part.id, parentRunId: epic.id },
          { id: plain.id, parentRunId: null },
        ]),
      );
    } finally {
      await db.close();
    }
  });

  it('counts a run started by hand once, while its start is accepted and after it is working', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      await db.app.get(CommandRepository).accept({
        type: 'start',
        key: 'by-hand',
        payload: {},
        create: { targetPath: null, startedBy: 'alice' },
        admit: () => undefined,
      });
      expect((await runs.heldPlaces()).length).toBe(1);

      await runs.begin('by-hand', 'requirements');
      expect((await runs.heldPlaces()).length).toBe(1);
    } finally {
      await db.close();
    }
  });

  it('counts none of: a run in its pipeline step, an epic claimed for its split pass, a waiting run, a planned task', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      await runs.begin('ci', 'pipeline');
      await runs.begin('split-new-row', 'implement', 'split');
      await made(db, 'split-existing-row');
      await runs.begin('split-existing-row', 'implement', 'split');
      await made(db, 'nothing');
      await made(db, 'ready', waitingOn(REASON.readyToMerge));
      await made(db, 'planned', waitingOn(REASON.notStarted));

      expect((await runs.heldPlaces()).length).toBe(0);
    } finally {
      await db.close();
    }
  });

  it('stores the runner of a claim for an existing row and for a key with no row yet', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      await made(db, 'existing');
      expect((await runs.begin('existing', 'implement', 'split')).runner).toBe('split');
      expect((await runs.begin('fresh', 'implement', 'split')).runner).toBe('split');
      expect((await runs.begin('plain', 'implement')).runner).toBe('agent');
    } finally {
      await db.close();
    }
  });
});

describe('RunRepository.heldPlaces for the runs a drive holds', () => {
  it('counts each driven run between its steps once: waiting with no reason, returned to implement, failed', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      await made(db, 'no-reason');
      await made(db, 'returned', waitingOn(REASON.returned));
      await made(db, 'failed', { state: 'failed' });
      await made(db, 'queued', waitingOn(REASON.queued));

      expect((await runs.heldPlaces(['no-reason', 'returned', 'failed', 'queued'])).length).toBe(4);
      // A key given twice counts its run once; the queued run holds its place by its turn, driven or not.
      expect((await runs.heldPlaces(['no-reason', 'no-reason'])).length).toBe(2);
    } finally {
      await db.close();
    }
  });

  it('counts none of the same rows when no drive holds them', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      await made(db, 'no-reason');
      await made(db, 'returned', waitingOn(REASON.returned));
      await made(db, 'failed', { state: 'failed' });

      expect((await runs.heldPlaces()).length).toBe(0);
      expect((await runs.heldPlaces(['some-other-run'])).length).toBe(0);
    } finally {
      await db.close();
    }
  });

  it('counts none of the driven runs with a wait of their own, at the pipeline step, at a split pass, stopped or done', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      await made(db, 'asks-planner', waitingOn(REASON.asksPlanner));
      await made(db, 'subtask-wait', waitingOn(ERROR_CODES.SUBTASK_WAITING));
      await made(db, 'host-unavailable', waitingOn(ERROR_CODES.HOST_UNAVAILABLE));
      await made(db, 'waits-for-main', waitingOn(REASON.waitsForMain));
      await made(db, 'pipeline-no-reason', { currentStep: 'pipeline' });
      await made(db, 'pipeline-failed', { state: 'failed', currentStep: 'pipeline' });
      await made(db, 'split-pass', { currentStep: 'implement', runner: 'split' });
      await made(db, 'stopped', { state: 'stopped' });
      await made(db, 'done', { state: 'done' });

      expect(
        (
          await runs.heldPlaces([
            'asks-planner',
            'subtask-wait',
            'host-unavailable',
            'waits-for-main',
            'pipeline-no-reason',
            'pipeline-failed',
            'split-pass',
            'stopped',
            'done',
          ])
        ).length,
      ).toBe(0);
    } finally {
      await db.close();
    }
  });
});

describe('RunRepository.unclaimedStarts', () => {
  const queued = { ...waitingOn(REASON.queued), backlogId: 1 };

  /** Accepts the start command of the run `key`, then moves it to `state`. */
  async function started(db: Db, key: string, state: 'accepted' | 'executing' | 'succeeded'): Promise<void> {
    const commands = db.app.get(CommandRepository);
    const { command } = await commands.accept({
      type: 'start',
      key,
      payload: {},
      create: { targetPath: null, startedBy: 'alice' },
      admit: () => undefined,
    });
    if (state === 'accepted') return;
    await commands.start(command.id);
    if (state === 'succeeded') await commands.finish(command.id, 'succeeded', null);
  }

  it('lists a queued run with no start command, a queued part, and one whose start command succeeded', async () => {
    const db = await repositoryDatabase();
    try {
      const epic = await made(db, 'epic');
      await made(db, 'no-command', queued);
      await made(db, 'part', { ...queued, parentRunId: epic.id });
      await made(db, 'succeeded', queued);
      await started(db, 'succeeded', 'succeeded');

      expect((await db.app.get(RunRepository).unclaimedStarts()).sort()).toEqual(['no-command', 'part', 'succeeded']);
    } finally {
      await db.close();
    }
  });

  it('lists none of: a queued run with an accepted or an executing start, a planned run', async () => {
    const db = await repositoryDatabase();
    try {
      await made(db, 'accepted', queued);
      await started(db, 'accepted', 'accepted');
      await made(db, 'executing', queued);
      await started(db, 'executing', 'executing');
      await made(db, 'planned', { ...waitingOn(REASON.notStarted), backlogId: 1 });

      expect(await db.app.get(RunRepository).unclaimedStarts()).toEqual([]);
    } finally {
      await db.close();
    }
  });
});
