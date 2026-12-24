import { LiveHub } from '../../live/live.hub';
import type { LiveChange } from '../../live/change';
import { EventRepository } from './event.repository';
import { readLoopDetail } from '../visits/loop-detail';
import { repositoryDatabase } from '../repository.spec-helpers';
import { RunRepository } from '../runs/run.repository';
import { DataSource } from 'typeorm';

describe('EventRepository', () => {
  it('records and reads loops, then appends the next attempt', async () => {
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

  describe('the figures a return keeps', () => {
    async function openSubtask() {
      const db = await repositoryDatabase();
      const data = db.app.get(DataSource);
      const runs = db.app.get(RunRepository);
      const epic = await runs.openWaiting('epic', '/target');
      await data.query(`UPDATE runs SET backlog_id = 4, milestone_id = 9 WHERE id = $1`, [epic.id]);
      const child = await runs.openSubtask('child', epic.id, 'T1');
      const parentReturns = async () =>
        (await data.query<{ n: number }[]>(`SELECT subtasks_returns AS n FROM runs WHERE id = $1`, [epic.id]))[0].n;
      const totals = () =>
        data.query<{ scope: string; returns: Record<string, number> }[]>(
          `SELECT scope, returns FROM figure_totals ORDER BY scope`,
        );
      const quarters = () =>
        data.query<{ returns: object; reasons: object; ci_returns: object; backlog_id: number }[]>(
          `SELECT backlog_id, returns, reasons, ci_returns FROM figure_quarters`,
        );
      return { db, events: db.app.get(EventRepository), child, parentReturns, totals, quarters };
    }

    it('adds a checks return of a subtask to its epic, to the totals of its scopes and to its quarter row', async () => {
      const { db, events, child, parentReturns, totals, quarters } = await openSubtask();
      try {
        await events.recordLoop(child, 'checks', 1, 'required checks failed', { commands: ['lint'] });
        expect(await parentReturns()).toBe(1);
        expect(await totals()).toEqual([
          { scope: 'all', returns: { checks: 1 } },
          { scope: 'backlog:4', returns: { checks: 1 } },
          { scope: 'milestone:9', returns: { checks: 1 } },
        ]);
        expect(await quarters()).toEqual([
          {
            backlog_id: 4,
            returns: { checks: 1 },
            reasons: {
              '["checks","required checks failed"]': 1,
              '["checks","required checks failed","lint"]': 1,
            },
            ci_returns: {},
          },
        ]);
      } finally {
        await db.close();
      }
    });

    it('adds a pipeline return to the returns of CI', async () => {
      const { db, events, child, quarters } = await openSubtask();
      try {
        await events.recordLoop(child, 'pipeline', 1, 'a job failed', { ciOnly: false });
        expect(await quarters()).toEqual([
          expect.objectContaining({ returns: { pipeline: 1 }, ci_returns: { withChecks: 1 } }),
        ]);
      } finally {
        await db.close();
      }
    });

    it('adds nothing for a rebase or a stall row', async () => {
      const { db, events, child, parentReturns, totals, quarters } = await openSubtask();
      try {
        await events.recordLoop(child, 'rebase', 1, 'x');
        await events.recordLoop(child, 'stall', 1, 'x');
        expect(await parentReturns()).toBe(0);
        expect(await totals()).toEqual([]);
        expect(await quarters()).toEqual([]);
        expect((await db.app.get(RunRepository).findById(child.id))!.returns).toBe(0);
      } finally {
        await db.close();
      }
    });
  });
});
