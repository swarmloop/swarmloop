import { DataSource } from 'typeorm';
import { AgentCallRepository } from '../agent-calls/agent-call.repository';
import {
  repositoryCall,
  repositoryDatabase,
  repositoryOpenRow,
  repositoryPaidCall,
  repositoryVisit,
} from '../repository.spec-helpers';
import { RunRepository } from '../runs/run.repository';
import { VisitStartRepository } from './visit-start.repository';
import { LIMIT_VISIT, VisitRepository } from './visit.repository';

describe('VisitRepository agent calls', () => {
  it('lists the calls of a visit with the ids that have a prompt or an answer, and reads no text', async () => {
    const db = await repositoryDatabase();
    try {
      const visits = db.app.get(VisitRepository);
      const run = await db.app.get(RunRepository).begin('run-1', 'code-review');
      const withTexts = await repositoryCall(db.app);
      const bare = await db.app.get(AgentCallRepository).open({
        kind: 'helper',
        startedAt: '2026-01-01T00:00:00.000Z',
        resumed: false,
        runtime: 'claude',
        model: 'test-model',
        requestText: '',
      });
      const stat = await visits.finishVisit(run, { ...repositoryVisit(), callIds: [withTexts, bare] });

      const log = await visits.exchangeLog([stat.id]);

      expect(log.rows.map((row) => row.id)).toEqual([withTexts, bare]);
      expect(log.withText).toEqual(new Set([withTexts]));
    } finally {
      await db.close();
    }
  });

  it('counts a visit the step made itself, and not one started from outside the step', async () => {
    const db = await repositoryDatabase();
    try {
      const visits = db.app.get(VisitRepository);
      const starts = db.app.get(VisitStartRepository);
      const run = await db.app.get(RunRepository).begin('run-outside', 'plan');
      const turn = await visits.finishVisit(run, {
        ...repositoryVisit(),
        step: 'plan',
        callIds: [await repositoryCall(db.app)],
      });
      await starts.note({
        runId: run.id,
        step: 'plan',
        attemptId: 'turn-1',
        startedBy: 'person',
        level: null,
        inputDigest: null,
        startReason: null,
        rerunUnfinished: false,
        outside: true,
        statId: turn.id,
        createdAt: '2026-01-01T00:00:00.000Z',
      });
      expect(await visits.hasAgentVisit(run.id, 'plan')).toBe(true);
      expect(await visits.hasStepVisit(run.id, 'plan')).toBe(false);
      await visits.finishVisit(run, { ...repositoryVisit(), step: 'plan', callIds: [await repositoryCall(db.app)] });
      expect(await visits.hasStepVisit(run.id, 'plan')).toBe(true);
    } finally {
      await db.close();
    }
  });

  it('links exactly the rows of its callIds and writes no exchange row of its own', async () => {
    const db = await repositoryDatabase();
    try {
      const visits = db.app.get(VisitRepository);
      const run = await db.app.get(RunRepository).begin('run-links', 'plan');
      const linked = [await repositoryCall(db.app), await repositoryCall(db.app)];
      const other = await repositoryCall(db.app);
      const stat = await visits.finishVisit(run, { ...repositoryVisit(), callIds: linked });
      expect((await visits.listExchanges([stat.id])).map((row) => row.id)).toEqual(linked);
      const all = await db.app
        .get(DataSource)
        .query('SELECT id, step_stat_id AS "statId" FROM agent_exchanges ORDER BY id');
      expect(all).toEqual([
        { id: linked[0], statId: stat.id },
        { id: linked[1], statId: stat.id },
        { id: other, statId: 0 },
      ]);
    } finally {
      await db.close();
    }
  });

  it('keeps the rows of a limited visit with it and gives the visit after it its own', async () => {
    const db = await repositoryDatabase();
    try {
      const visits = db.app.get(VisitRepository);
      const run = await db.app.get(RunRepository).begin('run-limited', 'plan');
      const limitedRows = [await repositoryCall(db.app)];
      const nextRows = [await repositoryCall(db.app), await repositoryCall(db.app)];
      const limited = await visits.finishVisit(run, { ...repositoryVisit(), ...LIMIT_VISIT, callIds: limitedRows });
      const next = await visits.finishVisit(run, { ...repositoryVisit(), callIds: nextRows });
      expect((await visits.listExchanges([limited.id])).map((row) => row.id)).toEqual(limitedRows);
      expect((await visits.listExchanges([next.id])).map((row) => row.id)).toEqual(nextRows);
    } finally {
      await db.close();
    }
  });

  it('keeps the rows a limited visit holds when the next visit lists them again', async () => {
    const db = await repositoryDatabase();
    try {
      const visits = db.app.get(VisitRepository);
      const run = await db.app.get(RunRepository).begin('run-chain', 'plan');
      const limitedRow = await repositoryCall(db.app);
      const nextRow = await repositoryCall(db.app);
      const limited = await visits.finishVisit(run, { ...repositoryVisit(), ...LIMIT_VISIT, callIds: [limitedRow] });
      const next = await visits.finishVisit(run, { ...repositoryVisit(), callIds: [limitedRow, nextRow] });
      expect((await visits.listExchanges([limited.id])).map((row) => row.id)).toEqual([limitedRow]);
      expect((await visits.listExchanges([next.id])).map((row) => row.id)).toEqual([nextRow]);
    } finally {
      await db.close();
    }
  });

  it('sums the report time of the calls of a code-review visit and not of its helpers', async () => {
    const db = await repositoryDatabase();
    try {
      const visits = db.app.get(VisitRepository);
      const calls = db.app.get(AgentCallRepository);
      const run = await db.app.get(RunRepository).begin('run-helper-time', 'code-review');
      const call = await repositoryCall(db.app);
      const helper = await calls.open({
        kind: 'helper',
        parentId: call,
        startedAt: '2026-01-01T00:00:00.000Z',
        resumed: false,
        runtime: 'claude',
        model: 'test-model',
        requestText: '',
      });
      await calls.finish(helper, {
        endKind: 'done',
        finishedAt: '2026-01-01T00:00:01.000Z',
        durationMs: 1000,
        responseText: '',
      });
      const stat = await visits.finishVisit(run, { ...repositoryVisit(), callIds: [call, helper] });
      expect(stat.reportMs).toBe(1000);
      expect((await db.app.get(RunRepository).findRun(run.key))?.activeMs).toBe(1000);
    } finally {
      await db.close();
    }
  });

  it('links nothing for a visit that ran no agent', async () => {
    const db = await repositoryDatabase();
    try {
      const visits = db.app.get(VisitRepository);
      const run = await db.app.get(RunRepository).begin('run-no-agent', 'plan');
      const stat = await visits.finishVisit(run, repositoryVisit());
      expect(await visits.listExchanges([stat.id])).toEqual([]);
      expect(await visits.hasAgentVisit(run.id, 'code-review')).toBe(false);
    } finally {
      await db.close();
    }
  });

  it('links a call made outside a step during its attempt to the visit of that attempt, and a ping to none', async () => {
    const db = await repositoryDatabase();
    try {
      const visits = db.app.get(VisitRepository);
      const run = await db.app.get(RunRepository).begin('run-outside', 'merge-request');
      const attemptId = run.activeAttempt!;
      const ask = await repositoryPaidCall(db.app, { runKey: run.key, attemptId }, 0.5);
      const ping = await repositoryPaidCall(db.app, { runKey: run.key, attemptId }, 0.1);
      await db.app.get(DataSource).query(`UPDATE agent_exchanges SET kind = 'ping' WHERE id = $1`, [ping]);
      const stat = await visits.finalize(attemptId, run, { ...repositoryVisit(), step: 'merge-request' });
      expect((await visits.listExchanges([stat!.id])).map((row) => row.id)).toEqual([ask]);
      expect(stat!.usd).toBe(0.5);
      expect((await db.app.get(AgentCallRepository).row(ping))?.stepStatId).toBe(0);
    } finally {
      await db.close();
    }
  });

  it('counts an unfinished row for no agent visit, and a visit that sent work back as a waiting one', async () => {
    const db = await repositoryDatabase();
    try {
      const visits = db.app.get(VisitRepository);
      const calls = db.app.get(AgentCallRepository);
      const run = await db.app.get(RunRepository).begin('run-1', 'implement');
      const open = await repositoryOpenRow(db.app, run.id, 'implement', 'done');
      await calls.linkVisit([await repositoryCall(db.app)], open);
      expect(await visits.hasAgentVisit(run.id, 'implement')).toBe(false);
      expect(await visits.hasStepVisit(run.id, 'implement')).toBe(false);
      await visits.finishVisit(run, {
        ...repositoryVisit(),
        step: 'implement',
        status: 'returned',
        callIds: [await repositoryCall(db.app)],
      });
      expect(await visits.hasAgentVisit(run.id, 'implement')).toBe(true);
      expect(await visits.hasStepVisit(run.id, 'implement')).toBe(true);
    } finally {
      await db.close();
    }
  });
});
