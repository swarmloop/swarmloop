import { DataSource } from 'typeorm';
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
      expect(await runs.heldPlaces()).toBe(0);

      await runs.begin('alone', 'implement');
      expect(await runs.heldPlaces()).toBe(1);

      const epic = await made(db, 'epic');
      await runs.begin('part', 'implement');
      await db.app.get(DataSource).getRepository(RunEntity).update({ key: 'part' }, { parentRunId: epic.id });
      expect(await runs.heldPlaces()).toBe(2);

      await runs.begin('epic-agent', 'implement', 'agent');
      expect(await runs.heldPlaces()).toBe(3);

      await made(db, 'queued', waitingOn(REASON.queued));
      expect(await runs.heldPlaces()).toBe(4);

      await runs.begin('start-waits', 'implement');
      const wait = startWaitColumns({ code: REASON.agentPlace, message: 'Waiting for a free agent place' });
      await db.app.get(DataSource).getRepository(RunEntity).update({ key: 'start-waits' }, wait);
      expect(await runs.heldPlaces()).toBe(5);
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
      expect(await runs.heldPlaces()).toBe(1);

      await runs.begin('by-hand', 'requirements');
      expect(await runs.heldPlaces()).toBe(1);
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

      expect(await runs.heldPlaces()).toBe(0);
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
