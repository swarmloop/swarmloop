import { repositoryDatabase, repositoryVisit } from '../repository.spec-helpers';
import type { RunEntity } from '../entities';
import { RunRepository } from '../runs/run.repository';
import { writeRunState } from '../run-state';
import { VisitRepository } from '../visits/visit.repository';
import { BacklogRepository } from './backlog.repository';

type Db = Awaited<ReturnType<typeof repositoryDatabase>>;

async function withBacklog(body: (db: Db, id: number, changedAt: () => Promise<string>) => Promise<void>) {
  const db = await repositoryDatabase();
  try {
    const backlogs = db.app.get(BacklogRepository);
    const { id } = await backlogs.saveBacklog({
      name: 'crm',
      owner: 'ada',
      repositories: ['web'],
      mergeMode: 'green',
      paused: false,
      createdAt: db.clock.iso(),
    });
    await body(db, id as number, async () => (await backlogs.findBacklog('crm'))!.changedAt);
  } finally {
    await db.close();
  }
}

/** A waiting run that belongs to the backlog, stored with the clock where it stands. */
async function openRun(db: Db, key: string, backlogId: number | null): Promise<RunEntity> {
  const run = db.app.get(RunRepository).newWaitingRun(key, '/target');
  run.backlogId = backlogId;
  return db.app.get(RunRepository).insertRun(run);
}

describe('the change times of a backlog row', () => {
  it('starts a new backlog changed when it was created, with no message', () =>
    withBacklog(async (db, id, changedAt) => {
      const stored = (await db.app.get(BacklogRepository).findBacklog('crm'))!;
      expect(stored).toMatchObject({ id, changedAt: stored.createdAt, lastMessageAt: null });
      expect(await changedAt()).toBe(stored.createdAt);
    }));

  it('moves changedAt when a run of the backlog is inserted, and not for a run with no backlog', () =>
    withBacklog(async (db, id, changedAt) => {
      const created = await changedAt();
      db.clock.advance(1000);
      await openRun(db, 'free', null);
      expect(await changedAt()).toBe(created);
      await openRun(db, 'run-1', id);
      expect(await changedAt()).toBe(db.clock.iso());
    }));

  it('moves changedAt on a change of a run, a claim and a release', () =>
    withBacklog(async (db, id, changedAt) => {
      const runs = db.app.get(RunRepository);
      await openRun(db, 'run-1', id);
      db.clock.advance(1000);
      await runs.change('run-1', (run) => {
        run.prompt = 'new';
      });
      expect(await changedAt()).toBe(db.clock.iso());

      db.clock.advance(1000);
      const claimed = await runs.claim('run-1', 'research');
      expect(await changedAt()).toBe(db.clock.iso());

      db.clock.advance(1000);
      await runs.release(claimed, { status: 'waiting' });
      expect(await changedAt()).toBe(db.clock.iso());
    }));

  it('moves changedAt when a visit ends and when its relaunch is ended', () =>
    withBacklog(async (db, id, changedAt) => {
      const runs = db.app.get(RunRepository);
      const visits = db.app.get(VisitRepository);
      await openRun(db, 'run-1', id);
      const begun = await runs.begin('run-1', 'code-review');
      db.clock.advance(1000);
      const finishedAt = db.clock.iso();
      const note = { at: finishedAt, relaunched: true };
      const cut = await visits.finalize(begun.activeAttempt, begun, {
        ...repositoryVisit(),
        finishedAt,
        killReason: 'process died',
        documents: [{ kind: 'interruption', fileName: '', body: JSON.stringify(note) }],
      });
      expect(await changedAt()).toBe(finishedAt);

      db.clock.advance(1000);
      const fresh = (await runs.findRun('run-1'))!;
      writeRunState(fresh, { status: 'failed', ownerPid: null });
      await visits.endRelaunch(fresh, cut!, { ...note, relaunched: false, cause: 'start' }, db.clock.iso());
      expect(await changedAt()).toBe(db.clock.iso());
    }));

  it('moves changedAt when a milestone is inserted, and not when one is updated', () =>
    withBacklog(async (db, id, changedAt) => {
      const backlogs = db.app.get(BacklogRepository);
      db.clock.advance(1000);
      const milestone = await backlogs.saveMilestone({
        backlogId: id,
        number: 1,
        title: 'M1',
        goal: '',
        status: 'active',
        createdAt: db.clock.iso(),
      });
      expect(await changedAt()).toBe(db.clock.iso());

      db.clock.advance(1000);
      await backlogs.saveMilestone({ ...milestone, title: 'Renamed' });
      expect(await changedAt()).toBe(milestone.createdAt);
    }));

  it('sets lastMessageAt from a new message, once per key, and leaves changedAt', () =>
    withBacklog(async (db, id, changedAt) => {
      const backlogs = db.app.get(BacklogRepository);
      const created = await changedAt();
      db.clock.advance(1000);
      const message = {
        backlogId: id,
        messageKey: 'm1',
        author: 'person' as const,
        kind: 'message' as const,
        text: 'hello',
        proposes: null,
        turn: null,
        attachments: [],
        offers: [],
        createdAt: db.clock.iso(),
      };
      expect(await backlogs.transaction((writers) => writers.addMessage(message))).toBe(true);
      db.clock.advance(1000);
      expect(
        await backlogs.transaction((writers) => writers.addMessage({ ...message, createdAt: db.clock.iso() })),
      ).toBe(false);
      expect((await backlogs.findBacklog('crm'))!.lastMessageAt).toBe(message.createdAt);
      expect(await changedAt()).toBe(created);
    }));

  it('keeps the times when a record read earlier is saved again', () =>
    withBacklog(async (db, id, changedAt) => {
      const backlogs = db.app.get(BacklogRepository);
      const before = (await backlogs.findBacklog('crm'))!;
      db.clock.advance(1000);
      await openRun(db, 'run-1', id);
      await backlogs.saveBacklog({ ...before, paused: true });
      expect(await changedAt()).toBe(db.clock.iso());
      expect((await backlogs.findBacklog('crm'))!.paused).toBe(true);
    }));
});
