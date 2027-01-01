import { Logger } from '@nestjs/common';
import { STEPS } from '../../../contract/steps/steps';
import { DataSource } from 'typeorm';
import { AgentCallRepository } from '../../agent-calls/agent-call.repository';
import { EventRepository } from '../../documents/event.repository';
import { repositoryDatabase, repositoryVisit } from '../../repository.spec-helpers';
import { RunRepository } from '../../runs/run.repository';
import { VisitRepository } from '../../visits/visit.repository';
import { KeptFiguresCatchUp } from './catch-up';

const AT = '2026-11-26T10:00:00.000Z';

/** Writes rows through the current writers, then puts them back as a build before the kept figures left them. */
async function olderBuildRows() {
  const db = await repositoryDatabase();
  const data = db.app.get(DataSource);
  const calls = db.app.get(AgentCallRepository);
  const run = await db.app.get(RunRepository).begin('run-old', 'implement');
  const kept = await db.app.get(RunRepository).begin('run-kept', 'implement');
  await data.query(
    `INSERT INTO backlog_turns (backlog_id, turn_key, status, runtime, model, usd, created_at)
     VALUES (1, 'turn-1', 'running', 'claude', 'opus', 0, $1)`,
    [AT],
  );
  const call = async (values: object, usd: number) => {
    const id = await calls.open({
      kind: 'call',
      startedAt: AT,
      resumed: false,
      runtime: 'claude',
      model: 'm',
      requestText: '',
      ...values,
    });
    await calls.addRequest(id, {
      model: 'm',
      input: 3,
      cacheRead: 5,
      cacheWrite: 7,
      output: 11,
      usd,
      price: { input: 5, output: 25 },
    });
    await calls.finish(id, { endKind: 'done', finishedAt: AT, durationMs: 400, responseText: '' });
    return id;
  };
  const attemptId = run.activeAttempt!;
  const held = await call({ runKey: run.key, step: 'implement', attemptId }, 0.5);
  await call({ runKey: run.key, step: 'implement', attemptId }, 0.25);
  await call({ runKey: run.key, attemptId, kind: 'ping' }, 0.125);
  await call({ turnKey: 'turn-1', backlog: 'b' }, 0.0625);
  await call({ runKey: kept.key, step: 'implement', attemptId: kept.activeAttempt! }, 1);
  await db.app.get(VisitRepository).finalize(attemptId, run, {
    ...repositoryVisit(),
    step: 'implement',
    callIds: [held],
    samples: [{ sampledAt: AT, cpuPercent: 40, rssBytes: 900, source: 'agent' }],
  });
  await db.app.get(EventRepository).recordLoop(run, 'review', 1, 'first');
  await db.app.get(EventRepository).recordLoop(run, 'merge-watch', 1, 'watch');

  const figures = async () => ({
    runs: await data.query(
      `SELECT key, spent_usd, tokens, active_ms, cpu_peak, mem_peak, returns FROM runs ORDER BY id`,
    ),
    turn: await data.query(`SELECT usd, tokens_in, tokens_out FROM backlog_turns WHERE turn_key = 'turn-1'`),
    visits: await data.query(`SELECT usd, tokens_in, tokens_out, report_ms FROM step_stats ORDER BY id`),
    calls: await data.query(`SELECT id, step_stat_id, kind FROM agent_exchanges ORDER BY id`),
  });
  const written = await figures();
  // As the older build wrote them: nothing kept, the figures empty, the attempt's second call linked to no visit.
  await data.query(`UPDATE agent_exchanges SET kept = 0, step_stat_id = 0 WHERE run_key = $1 OR turn_key IS NOT NULL`, [
    run.key,
  ]);
  await data.query(
    `UPDATE step_stats SET kept = 0, usd = 0, tokens_in = 0, tokens_out = 0, report_ms = 0 WHERE run_id = $1`,
    [run.id],
  );
  await data.query(`UPDATE loop_events SET kept = 0`);
  await data.query(
    `UPDATE runs SET spent_usd = 0, tokens = 0, active_ms = 0, cpu_peak = 0, mem_peak = 0, returns = 0 WHERE id = $1`,
    [run.id],
  );
  await data.query(`UPDATE backlog_turns SET usd = 0, tokens_in = 0, tokens_out = 0`);
  return { db, data, run, held, written, figures };
}

describe('the start pass that counts rows an older build wrote', () => {
  it('counts every figure into its run, turn and visit, links the attempt call, and changes nothing the second time', async () => {
    const { db, data, run, written, figures } = await olderBuildRows();
    try {
      const catchUp = db.app.get(KeptFiguresCatchUp);
      const openRows = async () =>
        data.query<{ step: string; status: string }[]>(
          `SELECT step, status FROM step_stats WHERE run_id = $1 AND finished_at IS NULL ORDER BY id`,
          [run.id],
        );
      const openBefore = await openRows();
      await catchUp.onModuleInit();
      const counted = await figures();
      expect(counted.runs).toEqual(written.runs);
      expect(counted.turn).toEqual(written.turn);
      expect(counted.visits).toEqual(written.visits);
      const linked = counted.calls.filter((row: { step_stat_id: number }) => row.step_stat_id > 0);
      expect(linked).toHaveLength(2);
      expect(counted.calls.find((row: { kind: string }) => row.kind === 'ping').step_stat_id).toBe(0);
      expect(
        await data.query(`SELECT 1 FROM agent_exchanges WHERE kept = 0 AND kind <> 'ping' AND run_key IS NOT NULL`),
      ).toEqual([]);
      // An unfinished row holds a status and no figures, so only the visits are counted into their runs.
      expect(await data.query(`SELECT 1 FROM step_stats WHERE kept = 0 AND finished_at IS NOT NULL`)).toEqual([]);
      // The unfinished rows hold the run's statuses, which the count leaves as they were.
      expect(await openRows()).toEqual(openBefore);
      // The begin of implement wrote done for each step before it, and implement's own row running.
      expect(openBefore).toEqual([
        ...STEPS.slice(0, STEPS.indexOf('implement')).map((step) => ({ step, status: 'done' })),
        { step: 'implement', status: 'running' },
      ]);
      expect(await data.query(`SELECT 1 FROM loop_events WHERE kept = 0`)).toEqual([]);
      await catchUp.onModuleInit();
      expect(await figures()).toEqual(counted);
      expect(await openRows()).toEqual(openBefore);
    } finally {
      await db.close();
    }
  });

  it('logs a warning instead of failing when a batch fails, and counts the rows at the next start', async () => {
    const { db, data, written, figures } = await olderBuildRows();
    try {
      const catchUp = db.app.get(KeptFiguresCatchUp);
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      jest.spyOn(data, 'transaction').mockRejectedValueOnce(new Error('disk is busy'));
      await expect(catchUp.onModuleInit()).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('disk is busy'));
      await catchUp.onModuleInit();
      expect((await figures()).runs).toEqual(written.runs);
    } finally {
      jest.restoreAllMocks();
      await db.close();
    }
  });
});
