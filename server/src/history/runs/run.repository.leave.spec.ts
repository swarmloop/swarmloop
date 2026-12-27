import { DataSource } from 'typeorm';
import { refusedAsBusy } from '../commands/run-busy';
import { repositoryDatabase } from '../repository.spec-helpers';
import { RunEntity } from './run.entity';
import { RunRepository } from './run.repository';

describe('leaveOwned', () => {
  it('marks the running runs this server owns and no other run', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      await runs.openWaiting('mine', '/target');
      await runs.openWaiting('foreign', '/target');
      await runs.openWaiting('idle', '/target');
      await runs.begin('mine', 'research');
      await runs.begin('foreign', 'research');
      await db.app.get(DataSource).getRepository(RunEntity).update({ key: 'foreign' }, { ownerInstance: 'other' });
      const revision = (await runs.findRun('mine'))!.revision;
      db.clock.advance(1000);
      await runs.leaveOwned();
      expect((await runs.findRun('mine'))?.leftAt).toBe(db.clock.iso());
      expect((await runs.findRun('mine'))?.revision).toBe(revision);
      expect((await runs.findRun('foreign'))?.leftAt).toBeNull();
      expect((await runs.findRun('idle'))?.leftAt).toBeNull();
    } finally {
      await db.close();
    }
  });

  it('refuses every claim from then on', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      await runs.openWaiting('run-1', '/target');
      expect(runs.leaving()).toBe(false);
      await runs.leaveOwned();
      expect(runs.leaving()).toBe(true);
      const refused = await runs.claim('run-1', 'research').catch((error: unknown) => error);
      expect(refusedAsBusy(refused)).toBe(true);
      expect((await runs.findRun('run-1'))?.status).toBe('waiting');
    } finally {
      await db.close();
    }
  });

  it('is cleared when the run is claimed again', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      await runs.openWaiting('run-1', '/target');
      await db.app.get(DataSource).getRepository(RunEntity).update({ key: 'run-1' }, { leftAt: db.clock.iso() });
      expect((await runs.findRun('run-1'))?.leftAt).not.toBeNull();
      const claimed = await runs.claim('run-1', 'research');
      expect(claimed.leftAt).toBeNull();
      expect((await runs.findRun('run-1'))?.leftAt).toBeNull();
    } finally {
      await db.close();
    }
  });
});
