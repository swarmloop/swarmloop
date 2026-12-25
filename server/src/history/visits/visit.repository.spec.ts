import { storedState, writeRunState } from '../run-state';
import { DocumentRepository } from '../documents/document.repository';
import { repositoryCall, repositoryDatabase, repositoryPaidCall, repositoryVisit } from '../repository.spec-helpers';
import { RunRepository } from '../runs/run.repository';
import { VisitStartRepository } from './visit-start.repository';
import { AgentCallRepository } from '../agent-calls/agent-call.repository';
import { LIMIT_VISIT, VisitRepository } from './visit.repository';
import { DataSource } from 'typeorm';
import type { LiveChange } from '../../live/change';
import { LiveHub } from '../../live/live.hub';
import { meterDatabase } from '../../api/database-meter.spec-helpers';
import { judge } from '../database/query-budget';
import { reportOf } from '../../testing/query-count.spec-helpers';

const VISIT_END = { kind: 'visit end', name: 'visit end' } as const;

/** The statements that read the visit rows: other work of the database in the meantime is not the read under test. */
function statReads(sources: string[]): string[] {
  return sources.filter((sql) => sql.includes('"step_stats"'));
}

describe('VisitRepository', () => {
  it('tells the live hub each document it stored with its row id, and the visit with its own', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).begin('run-visit', 'code-review');
      const heard: LiveChange[] = [];
      db.app.get(LiveHub).onChanged((change) => heard.push(change));
      const stat = await db.app.get(VisitRepository).finishVisit(run, { ...repositoryVisit(), step: 'code-review' });
      const [stored] = await db.app.get(DocumentRepository).listDocuments(run.id);
      expect(stored.stepStatId).toBe(stat.id);
      expect(heard).toEqual([
        { kind: 'document', key: 'run-visit', document: 'review_report', id: stored.id },
        { kind: 'visit', key: 'run-visit', step: 'code-review', id: stat.id },
      ]);
    } finally {
      await db.close();
    }
  });

  it('tells the live hub the visit a finalize stored with its id, and with none for a stale attempt', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).begin('run-final', 'code-review');
      const heard: LiveChange[] = [];
      db.app.get(LiveHub).onChanged((change) => heard.push(change));
      const visits = db.app.get(VisitRepository);
      const stat = await visits.finalize(run.activeAttempt, run, { ...repositoryVisit(), step: 'code-review' });
      const [stored] = await db.app.get(DocumentRepository).listDocuments(run.id);
      expect(heard).toEqual([
        { kind: 'document', key: 'run-final', document: 'review_report', id: stored.id },
        { kind: 'visit', key: 'run-final', step: 'code-review', id: stat?.id },
      ]);
      heard.length = 0;
      expect(await visits.finalize('another-attempt', run, { ...repositoryVisit(), step: 'code-review' })).toBeNull();
      expect(heard).toEqual([
        { kind: 'document', key: 'run-final', document: 'review_report', id: undefined },
        { kind: 'visit', key: 'run-final', step: 'code-review', id: undefined },
      ]);
    } finally {
      await db.close();
    }
  });

  it('ends a visit in an operation of its own that sends nothing after its commit and leaves the run as stored', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      const run = await runs.begin('run-end', 'code-review');
      const documents = ['a', 'b', 'c'].map((kind) => ({ kind, fileName: '', body: `${kind} body` }));

      const { report } = await reportOf(VISIT_END, () =>
        db.app.get(VisitRepository).finalize(run.activeAttempt, run, { ...repositoryVisit(), documents }),
      );

      const commits = report.statements.map(({ text }) => /^\s*COMMIT\b/i.test(text));
      expect(commits.lastIndexOf(true)).toBe(report.statements.length - 1);
      expect(run).toEqual((await runs.findRun('run-end'))!);
    } finally {
      await db.close();
    }
  });

  it('ends the visit of a backlog subtask within 20 queries whatever its samples, with the figures stored as before', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      const data = db.app.get(DataSource);
      const counts: number[] = [];
      for (const [index, sampleCount] of [1, 50].entries()) {
        const [backlogId, milestoneId] = [10 + index, 20 + index];
        const epic = await runs.openWaiting(`epic-${index}`, '/target');
        await data.query('UPDATE runs SET backlog_id = $1, milestone_id = $2 WHERE id = $3', [
          backlogId,
          milestoneId,
          epic.id,
        ]);
        await runs.openSubtask(`task-${index}`, epic.id, `task-${index}`);
        const run = await runs.claim(`task-${index}`, 'implement');
        const samples = Array.from({ length: sampleCount }, (_, at) => ({
          ...repositoryVisit().samples[0],
          sampledAt: `2026-01-01T00:00:${String(at).padStart(2, '0')}.000Z`,
        }));
        const documents = [{ kind: 'handoff', fileName: '', body: 'handoff body' }];
        const visit = { ...repositoryVisit(), step: 'implement', durationMs: 1500, samples, documents };

        const { report } = await reportOf(VISIT_END, () =>
          db.app.get(VisitRepository).finalize(run.activeAttempt, run, visit),
        );

        counts.push(report.statements.length);
        expect(judge(report)).toEqual([]);
        expect(run).toEqual((await runs.findRun(run.key))!);
        const [{ active_ms: activeMs }] = await data.query<{ active_ms: number }[]>(
          'SELECT active_ms FROM runs WHERE id = $1',
          [run.id],
        );
        expect(activeMs).toBe(1500);
        const totals = await data.query<{ scope: string; active_ms: number }[]>(
          'SELECT scope, active_ms FROM figure_totals WHERE scope IN ($1, $2, $3)',
          ['all', `backlog:${backlogId}`, `milestone:${milestoneId}`],
        );
        expect(totals).toHaveLength(3);
        // `all` also holds the visit of the run before it; the scopes of this run hold its visit alone.
        for (const scope of [`backlog:${backlogId}`, `milestone:${milestoneId}`]) {
          expect(totals.find((total) => total.scope === scope)?.active_ms).toBe(activeMs);
        }
        expect(totals.find(({ scope }) => scope === 'all')?.active_ms).toBe(1500 * (index + 1));
        const [parent] = await data.query<{ subtasks_active_ms: number }[]>(
          'SELECT subtasks_active_ms FROM runs WHERE id = $1',
          [epic.id],
        );
        expect(parent.subtasks_active_ms).toBe(activeMs);
        const [{ visits }] = await data.query<{ visits: number }[]>(
          'SELECT SUM(visits) AS visits FROM figure_quarters WHERE backlog_id = $1',
          [backlogId],
        );
        expect(Number(visits)).toBe(1);
        const stored = await db.app.get(DocumentRepository).listDocuments(run.id);
        expect(stored.map(({ kind }) => kind)).toEqual(['handoff']);
      }
      expect(counts[0]).toBe(counts[1]);
      expect(counts[0]).toBeLessThanOrEqual(20);
    } finally {
      await db.close();
    }
  });

  it('ends the visit that fails a top-level backlog run within 20 queries whatever its samples, with its outcome figures', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      const data = db.app.get(DataSource);
      const counts: number[] = [];
      for (const [index, sampleCount] of [1, 50].entries()) {
        const [backlogId, milestoneId] = [30 + index, 40 + index];
        const key = `failing-${index}`;
        await runs.begin(key, 'implement');
        await data.query('UPDATE runs SET backlog_id = $1, milestone_id = $2 WHERE key = $3', [
          backlogId,
          milestoneId,
          key,
        ]);
        const run = (await runs.findRun(key))!;
        const callIds = [await repositoryPaidCall(db.app, { runKey: key }, 0.5)];
        const samples = Array.from({ length: sampleCount }, (_, at) => ({
          ...repositoryVisit().samples[0],
          sampledAt: `2026-01-01T00:00:${String(at).padStart(2, '0')}.000Z`,
        }));
        const visit = { ...repositoryVisit(), step: 'implement', samples, callIds };
        writeRunState(run, { status: 'failed', at: visit.finishedAt });

        const { report } = await reportOf(VISIT_END, () =>
          db.app.get(VisitRepository).finalize(run.activeAttempt, run, visit),
        );

        counts.push(report.statements.length);
        expect(judge(report)).toEqual([]);
        expect(run).toEqual((await runs.findRun(key))!);
        expect(run.status).toBe('failed');
        const [quarter] = await data.query<{ failed: number; visits: number }[]>(
          'SELECT SUM(failed) AS failed, SUM(visits) AS visits FROM figure_quarters WHERE backlog_id = $1',
          [backlogId],
        );
        expect(Number(quarter.failed)).toBe(1);
        expect(Number(quarter.visits)).toBe(1);
        const totals = await data.query<{ scope: string; failed: number }[]>(
          'SELECT scope, failed FROM figure_totals WHERE scope IN ($1, $2, $3)',
          ['all', `backlog:${backlogId}`, `milestone:${milestoneId}`],
        );
        expect(totals).toHaveLength(3);
        for (const scope of [`backlog:${backlogId}`, `milestone:${milestoneId}`]) {
          expect(totals.find((total) => total.scope === scope)?.failed).toBe(1);
        }
        // `all` also holds the run before it.
        expect(totals.find(({ scope }) => scope === 'all')?.failed).toBe(index + 1);
      }
      expect(counts[0]).toBe(counts[1]);
      expect(counts[0]).toBeLessThanOrEqual(20);
    } finally {
      await db.close();
    }
  });

  it('leaves what a finalize sends to its own budget when a step runs it', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).begin('run-in-step', 'code-review');
      const { report } = await reportOf({ kind: 'step', name: 'step code-review' }, () =>
        db.app.get(VisitRepository).finalize(run.activeAttempt, run, repositoryVisit()),
      );

      expect(report.statements.length).toBeGreaterThan(0);
      expect(report.statements.every(({ judgedApart }) => judgedApart)).toBe(true);
      expect(judge(report)).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('keeps a per-visit record on each visit when their contents are identical', async () => {
    const db = await repositoryDatabase();
    try {
      const visits = db.app.get(VisitRepository);
      const run = await db.app.get(RunRepository).begin('run-errors', 'code-review');
      const visit = {
        ...repositoryVisit(),
        documents: [{ kind: 'answer_errors', fileName: '', body: '["decision: invalid"]\n', perVisit: true }],
      };
      const first = await visits.finishVisit(run, visit);
      const second = await visits.finishVisit(run, visit);
      const documents = await db.app.get(DocumentRepository).listDocuments(run.id);
      expect(documents.map((document) => document.stepStatId)).toEqual([first.id, second.id]);
    } finally {
      await db.close();
    }
  });

  it('stores the state of the questions a visit stores in the write that finalizes it', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      const run = await runs.begin('run-asks', 'research');
      writeRunState(run, { status: 'waiting' });
      const visit = {
        ...repositoryVisit(),
        step: 'research',
        documents: [{ kind: 'questions', fileName: '', body: '- Which store?\n' }],
      };
      const { report } = await reportOf(VISIT_END, () =>
        db.app.get(VisitRepository).finalize(run.activeAttempt, run, visit),
      );
      const sources = report.statements.map(({ text }) => text);
      expect(sources.length).toBeLessThanOrEqual(20);
      expect(judge(report)).toEqual([]);
      // The state is the last write of the run, and the transaction reads no run after it.
      const stateWrite = sources.map((sql) => /^UPDATE "runs" SET "state/.test(sql)).lastIndexOf(true);
      expect(stateWrite).toBeGreaterThan(0);
      expect(sources.slice(stateWrite + 1).filter((sql) => /FROM "?runs"?/.test(sql))).toEqual([]);
      const expected = { state: 'waiting', reason: { code: 'NEEDS_ANSWERS' } };
      expect(storedState((await runs.findRun('run-asks'))!)).toMatchObject(expected);
      expect(storedState(run)).toMatchObject(expected);
      expect(run).toEqual((await runs.findRun('run-asks'))!);
    } finally {
      await db.close();
    }
  });

  it('reads the latest visit of each run with its id, kill reason, reason code, attempt and end time', async () => {
    const db = await repositoryDatabase();
    try {
      const visits = db.app.get(VisitRepository);
      const runs = db.app.get(RunRepository);
      const first = await runs.begin('run-latest-1', 'code-review');
      const second = await runs.begin('run-latest-2', 'code-review');
      const attempt = first.activeAttempt;
      await visits.finishVisit(first, { ...repositoryVisit(), killReason: 'timeout' });
      const last = (await visits.finalize(attempt, first, {
        ...repositoryVisit(),
        killReason: 'process died',
        code: 'SPEND_LIMIT',
      }))!;
      const other = await visits.finishVisit(second, repositoryVisit());

      const latest = await visits.latestVisits([first.id, second.id]);

      expect(latest.get(first.id)).toMatchObject({
        id: last.id,
        killReason: 'process died',
        reasonCode: 'SPEND_LIMIT',
        attemptId: attempt,
        finishedAt: last.finishedAt,
      });
      expect(latest.get(second.id)).toMatchObject({ id: other.id, reasonCode: null });
      expect(await visits.latestVisits([])).toEqual(new Map());
    } finally {
      await db.close();
    }
  });

  it('ends the relaunch of a cut visit with the run and the note in one write, and not when the run moved', async () => {
    const db = await repositoryDatabase();
    try {
      const visits = db.app.get(VisitRepository);
      const runs = db.app.get(RunRepository);
      const begun = await runs.begin('run-ended', 'code-review');
      const note = { at: '2026-11-14T20:29:00.000Z', relaunched: true };
      const cut = await visits.finalize(begun.activeAttempt, begun, {
        ...repositoryVisit(),
        killReason: 'process died',
        documents: [{ kind: 'interruption', fileName: '', body: JSON.stringify(note) }],
      });
      const ended = { ...note, relaunched: false, cause: 'start' as const };
      const noteOf = async () =>
        (await db.app.get(DocumentRepository).listDocuments(begun.id)).find(
          (document) => document.kind === 'interruption' && document.stepStatId === cut!.id,
        )?.body;

      const stale = { ...begun, revision: begun.revision - 1 };
      writeRunState(stale, { status: 'failed', ownerPid: null });
      expect(await visits.endRelaunch(stale, cut!, ended, note.at)).toBe(false);
      expect(JSON.parse((await noteOf())!)).toEqual(note);

      const fresh = (await runs.findRun('run-ended'))!;
      writeRunState(fresh, { status: 'failed', ownerPid: null });
      const heard: LiveChange[] = [];
      db.app.get(LiveHub).onChanged((change) => heard.push(change));
      expect(await visits.endRelaunch(fresh, cut!, ended, note.at)).toBe(true);
      const [stored] = (await db.app.get(DocumentRepository).listDocuments(begun.id)).filter(
        (document) => document.kind === 'interruption',
      );
      expect(heard).toContainEqual({ kind: 'document', key: 'run-ended', document: 'interruption', id: stored.id });
      expect((await runs.findRun('run-ended'))!.status).toBe('failed');
      expect(JSON.parse((await noteOf())!)).toEqual(ended);
    } finally {
      await db.close();
    }
  });

  it('ends a relaunch of a held copy without setting back a generation written since', async () => {
    const db = await repositoryDatabase();
    try {
      const visits = db.app.get(VisitRepository);
      const runs = db.app.get(RunRepository);
      const begun = await runs.begin('run-held', 'code-review');
      const note = { at: '2026-11-14T20:29:00.000Z', relaunched: true };
      const cut = await visits.finalize(begun.activeAttempt, begun, {
        ...repositoryVisit(),
        killReason: 'process died',
        documents: [{ kind: 'interruption', fileName: '', body: JSON.stringify(note) }],
      });
      const held = (await runs.findRun('run-held'))!;
      await runs.bumpGeneration('run-held');
      held.prompt = 'changed';
      expect(await visits.endRelaunch(held, cut!, { ...note, relaunched: false, cause: 'start' }, note.at)).toBe(true);
      expect(await runs.findRun('run-held')).toEqual(expect.objectContaining({ prompt: 'changed', generation: 1 }));
      expect(held.generation).toBe(1);
    } finally {
      await db.close();
    }
  });

  it('reads the visit rows of many runs in one statement, the same as one run at a time', async () => {
    const db = await repositoryDatabase();
    try {
      const visits = db.app.get(VisitRepository);
      const runs = db.app.get(RunRepository);
      const first = await runs.begin('run-first', 'code-review');
      const second = await runs.begin('run-second', 'code-review');
      const idle = await runs.openWaiting('run-idle', '/target');
      await visits.finishVisit(first, repositoryVisit());
      await visits.finishVisit(second, repositoryVisit());
      await visits.finishVisit(first, repositoryVisit());

      const ids = [first.id, second.id, idle.id];
      const { result, sources } = await meterDatabase(db.app.get(DataSource)).measure(() => visits.statsOfRuns(ids));
      expect(statReads(sources)).toHaveLength(1);
      expect([...result.keys()]).toEqual(ids);
      for (const id of ids) expect(result.get(id)).toEqual(await visits.listStats(id));
      expect(result.get(first.id)).toHaveLength(2);
      expect(result.get(idle.id)).toEqual([]);
      const none = await meterDatabase(db.app.get(DataSource)).measure(() => visits.statsOfRuns([]));
      expect([statReads(none.sources).length, none.result.size]).toEqual([0, 0]);
    } finally {
      await db.close();
    }
  });

  it('creates a visit with related rows, reads it and updates its stat', async () => {
    const db = await repositoryDatabase();
    try {
      const visits = db.app.get(VisitRepository);
      const runs = db.app.get(RunRepository);
      const run = await runs.begin('run-1', 'code-review');
      const stat = await visits.finishVisit(run, { ...repositoryVisit(), callIds: [await repositoryCall(db.app)] });
      expect(await visits.listStats(run.id)).toEqual([stat]);
      expect(await visits.listSamples([stat.id])).toEqual([
        expect.objectContaining({ stepStatId: stat.id, cpuPercent: 10, rssBytes: 100 }),
      ]);
      expect(await visits.listExchanges([stat.id])).toEqual([
        expect.objectContaining({ stepStatId: stat.id, chatId: 'chat-1' }),
      ]);
      expect(stat.reportMs).toBe(1000);
      expect((await runs.findRun(run.key))?.activeMs).toBe(1000);
      expect(await db.app.get(DocumentRepository).latestBody(run.key, 'review_report')).toBe('first report');
      stat.tokensOut = 8;
      await visits.saveStat(stat);
      expect((await visits.listStats(run.id))[0].tokensOut).toBe(8);
      const second = await visits.finishVisit(run, repositoryVisit());
      expect(second.attempt).toBe(2);
      expect(await db.app.get(DocumentRepository).listDocuments(run.id)).toHaveLength(1);
      expect(await visits.listSamples([])).toEqual([]);
      expect(await visits.listExchanges([])).toEqual([]);
      expect(await visits.exchangeLog([])).toEqual({ rows: [], withText: new Set() });
    } finally {
      await db.close();
    }
  });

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

  it('records the runtime of the agent next to its model, and null for a visit that names none', async () => {
    const db = await repositoryDatabase();
    try {
      const visits = db.app.get(VisitRepository);
      const run = await db.app.get(RunRepository).begin('run-1', 'code-review');
      await visits.finishVisit(run, { ...repositoryVisit(), runtime: 'codex', model: 'gpt-6.1-sol' });
      await visits.finishVisit(run, repositoryVisit());
      const stats = await visits.listStats(run.id);
      expect(stats.map((stat) => stat.runtime)).toEqual(['codex', null]);
      expect(stats[0].model).toBe('gpt-6.1-sol');
    } finally {
      await db.close();
    }
  });

  it('records the effort of a visit and why, and null for a visit that names none', async () => {
    const db = await repositoryDatabase();
    try {
      const visits = db.app.get(VisitRepository);
      const run = await db.app.get(RunRepository).begin('run-effort', 'code-review');
      await visits.finishVisit(run, { ...repositoryVisit(), effort: 'high', effortNote: 'epic' });
      await visits.finishVisit(run, repositoryVisit());
      const stats = await visits.listStats(run.id);
      expect(stats.map((stat) => stat.effort)).toEqual(['high', null]);
      expect(stats.map((stat) => stat.effortNote)).toEqual(['epic', null]);
    } finally {
      await db.close();
    }
  });

  it('keeps the content a checks visit ran on, and reads the newest checks visit', async () => {
    const db = await repositoryDatabase();
    try {
      const visits = db.app.get(VisitRepository);
      const run = await db.app.get(RunRepository).begin('run-checked', 'checks');
      expect(await visits.latestChecked(run.id)).toBeNull();
      await visits.finishVisit(run, { ...repositoryVisit(), step: 'checks', checkedCommits: { 'g/p': 'tree-1' } });
      expect(await visits.latestChecked(run.id)).toEqual({ 'g/p': 'tree-1' });
      await visits.finishVisit(run, { ...repositoryVisit(), step: 'checks' });
      expect(await visits.latestChecked(run.id)).toBeNull();
    } finally {
      await db.close();
    }
  });

  it('sets the active time and raises the peaks of the run for a visit stored by finishVisit and by finalize', async () => {
    const db = await repositoryDatabase();
    try {
      const visits = db.app.get(VisitRepository);
      const data = db.app.get(DataSource);
      const run = await db.app.get(RunRepository).begin('run-kept', 'implement');
      const figures = async () =>
        (
          await data.query(`SELECT active_ms AS "activeMs", cpu_peak AS cpu, mem_peak AS mem FROM runs WHERE id = $1`, [
            run.id,
          ])
        )[0];
      const draft = { ...repositoryVisit(), step: 'implement' };
      await visits.finishVisit(run, draft);
      expect(await figures()).toEqual({ activeMs: 1000, cpu: 10, mem: 100 });
      await visits.finalize(run.activeAttempt, run, {
        ...draft,
        samples: [{ sampledAt: draft.startedAt, cpuPercent: 4, rssBytes: 300, source: 'agent' }],
      });
      expect(await figures()).toEqual({ activeMs: 2000, cpu: 10, mem: 300 });
    } finally {
      await db.close();
    }
  });

  it("adds a checks visit's time to the run's checks time and a pipeline visit's to its CI time", async () => {
    const db = await repositoryDatabase();
    try {
      const visits = db.app.get(VisitRepository);
      const data = db.app.get(DataSource);
      const run = await db.app.get(RunRepository).begin('run-checks-time', 'checks');
      const times = async () =>
        Object.values(
          (await data.query(`SELECT checks_ms, ci_ms FROM runs WHERE id = $1`, [run.id]))[0] as Record<string, number>,
        ).map(Number);
      await visits.finishVisit(run, { ...repositoryVisit(), step: 'checks' });
      expect(await times()).toEqual([1000, 0]);
      await visits.finishVisit(run, { ...repositoryVisit(), step: 'pipeline' });
      expect(await times()).toEqual([1000, 1000]);
      await visits.finishVisit(run, { ...repositoryVisit(), step: 'implement' });
      expect(await times()).toEqual([1000, 1000]);
    } finally {
      await db.close();
    }
  });

  it('writes the money and tokens of a visit as the sums of every call it holds, helpers included', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).begin('run-sums', 'implement');
      const first = await repositoryPaidCall(db.app, { runKey: run.key }, 0.5);
      const second = await repositoryPaidCall(db.app, { runKey: run.key }, 0.25);
      const helper = await repositoryPaidCall(db.app, { runKey: run.key, kind: 'helper' }, 9);
      const stat = await db.app.get(VisitRepository).finishVisit(run, {
        ...repositoryVisit(),
        usd: 99,
        tokensIn: 99,
        tokensOut: 99,
        callIds: [first, second, helper],
      });
      expect(stat).toMatchObject({ usd: 9.75, tokensIn: 18, tokensOut: 12 });
    } finally {
      await db.close();
    }
  });

  it('reads the visit rows of a run by their ids, oldest first, and none of another run or of another id', async () => {
    const db = await repositoryDatabase();
    try {
      const visits = db.app.get(VisitRepository);
      const runs = db.app.get(RunRepository);
      const run = await runs.begin('run-1', 'code-review');
      const other = await runs.begin('run-2', 'code-review');
      const first = await visits.finishVisit(run, repositoryVisit());
      const foreign = await visits.finishVisit(other, repositoryVisit());
      const second = await visits.finishVisit(run, repositoryVisit());
      const third = await visits.finishVisit(run, repositoryVisit());
      expect(await visits.statsByIds(run.id, [third.id, first.id, foreign.id])).toEqual([first, third]);
      expect(await visits.statsByIds(run.id, [second.id])).toEqual([second]);
      expect(await visits.statsByIds(run.id, [])).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('reads the newest visit row of a run of any step, and none for a run without one', async () => {
    const db = await repositoryDatabase();
    try {
      const visits = db.app.get(VisitRepository);
      const runs = db.app.get(RunRepository);
      const run = await runs.begin('run-1', 'code-review');
      const other = await runs.begin('run-2', 'code-review');
      expect(await visits.lastStat(run.id)).toBeNull();
      await visits.finishVisit(run, repositoryVisit());
      const last = await visits.finishVisit(run, { ...repositoryVisit(), step: 'checks' });
      await visits.finishVisit(other, repositoryVisit());
      expect(await visits.lastStat(run.id)).toEqual(last);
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
});
