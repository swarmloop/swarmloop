import { LiveHub } from '../../live/live.hub';
import type { LiveChange } from '../../live/change';
import { EventRepository } from './event.repository';
import { readLoopDetail } from '../visits/loop-detail';
import { repositoryDatabase, repositoryVisit } from '../repository.spec-helpers';
import { RunRepository } from '../runs/run.repository';
import { VisitRepository } from '../visits/visit.repository';
import { DataSource } from 'typeorm';

describe('EventRepository', () => {
  it('records and reads loops, then appends the next attempt and reads visit HTTP calls', async () => {
    const db = await repositoryDatabase();
    try {
      const events = db.app.get(EventRepository);
      const run = await db.app.get(RunRepository).begin('run-1', 'code-review');
      await events.recordLoop(run, 'review', 1, 'first');
      expect(await events.listLoops(run.id)).toEqual([
        expect.objectContaining({ counter: 'review', attempt: 1, reason: 'first' }),
      ]);
      await events.recordLoop(run, 'review', 2, 'updated');
      expect((await events.listLoops(run.id)).map((row) => row.attempt)).toEqual([1, 2]);
      const visit = repositoryVisit();
      visit.httpCalls.push({
        provider: 'other',
        method: 'GET',
        url: 'https://example.test',
        statusCode: 200,
        durationMs: 10,
        error: null,
      });
      const stat = await db.app.get(VisitRepository).finishVisit(run, visit);
      expect(await events.listHttpCalls(run.id)).toEqual([
        expect.objectContaining({ runId: run.id, stepStatId: stat.id, statusCode: 200 }),
      ]);
    } finally {
      await db.close();
    }
  });

  it('adds one to the returns of the run for a return, and none for a watch, a wait, a stall or a rebase', async () => {
    const db = await repositoryDatabase();
    try {
      const events = db.app.get(EventRepository);
      const run = await db.app.get(RunRepository).begin('run-returns', 'code-review');
      const returns = async () =>
        (
          await db.app.get(DataSource).query<{ returns: number }[]>(`SELECT returns FROM runs WHERE id = $1`, [run.id])
        )[0].returns;
      await events.recordLoop(run, 'review', 1, 'first');
      await events.recordLoop(run, 'checks', 1, 'again');
      expect(await returns()).toBe(2);
      for (const counter of ['merge-watch', 'ci-wait', 'stall', 'rebase']) {
        await events.recordLoop(run, counter, 1, 'x');
      }
      expect(await returns()).toBe(2);
      const kept = await db.app.get(DataSource).query(`SELECT COUNT(*) AS n FROM loop_events WHERE kept = 1`);
      expect(kept).toEqual([{ n: 6 }]);
    } finally {
      await db.close();
    }
  });

  it('stores the detail of a return as JSON, and null when there is none', async () => {
    const db = await repositoryDatabase();
    try {
      const events = db.app.get(EventRepository);
      const run = await db.app.get(RunRepository).begin('run-2', 'checks');
      await events.recordLoop(run, 'checks', 1, 'required checks failed', { commands: ['npm test'] });
      await events.recordLoop(run, 'checks', 2, 'required checks failed');
      const [first, second] = await events.listLoops(run.id);
      expect(readLoopDetail(first.detail)).toEqual({ commands: ['npm test'] });
      expect(second.detail).toBeNull();
    } finally {
      await db.close();
    }
  });

  it('announces the run it recorded a loop for, after the row is listed', async () => {
    const db = await repositoryDatabase();
    try {
      const events = db.app.get(EventRepository);
      const run = await db.app.get(RunRepository).begin('run-3', 'checks');
      const noticed: LiveChange[] = [];
      db.app.get(LiveHub).onChanged((change) => noticed.push(change));

      await events.recordLoop(run, 'checks', 1, 'required checks failed');

      expect(noticed).toEqual([{ kind: 'loop', key: 'run-3' }]);
      expect(await events.listLoops(run.id)).toHaveLength(1);
    } finally {
      await db.close();
    }
  });
});
