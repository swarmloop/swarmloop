import { DataSource } from 'typeorm';
import { AgentCallRepository } from '../../agent-calls/agent-call.repository';
import { EventRepository } from '../../documents/event.repository';
import { repositoryDatabase, repositoryVisit } from '../../repository.spec-helpers';
import { RunRepository } from '../../runs/run.repository';
import { VisitRepository } from '../../visits/visit.repository';
import { recountRuns } from './run-recount';
import { recountTurns } from './turn-recount';

const AT = '2026-11-26T10:00:00.000Z';

describe('the writers of the kept figures and the recount', () => {
  it('leave the run row and the turn row as they are when every row is counted again', async () => {
    const db = await repositoryDatabase();
    try {
      const data = db.app.get(DataSource);
      const calls = db.app.get(AgentCallRepository);
      const visits = db.app.get(VisitRepository);
      const events = db.app.get(EventRepository);
      const run = await db.app.get(RunRepository).begin('run-scenario', 'implement');
      await data.query(
        `INSERT INTO backlog_turns (backlog_id, turn_key, status, runtime, model, usd, created_at)
         VALUES (1, 'turn-1', 'running', 'claude', 'opus', 0, $1)`,
        [AT],
      );
      const call = async (values: object, usd: number, requests = 1) => {
        const id = await calls.open({
          kind: 'call',
          startedAt: AT,
          resumed: false,
          runtime: 'claude',
          model: 'm',
          requestText: '',
          ...values,
        });
        for (let n = 0; n < requests; n++) {
          await calls.addRequest(id, {
            model: 'm',
            input: 3,
            cacheRead: 5,
            cacheWrite: 7,
            output: 11,
            usd,
            price: { input: 5, output: 25 },
          });
        }
        await calls.finish(id, { endKind: 'done', finishedAt: AT, durationMs: 400, responseText: '' });
        return id;
      };
      const attemptId = run.activeAttempt!;
      const first = await call({ runKey: run.key, step: 'implement', attemptId }, 0.5, 3);
      await call({ runKey: run.key, attemptId, kind: 'ping' }, 0.125);
      await call({ turnKey: 'turn-1', backlog: 'b' }, 0.0625, 2);
      await call({ runKey: run.key, step: 'implement', attemptId }, 0.25);
      await visits.finishVisit(run, {
        ...repositoryVisit(),
        step: 'implement',
        callIds: [first],
        samples: [{ sampledAt: AT, cpuPercent: 40, rssBytes: 900, source: 'agent' }],
      });
      await visits.finalize(attemptId, run, { ...repositoryVisit(), step: 'code-review' });
      await events.recordLoop(run, 'review', 1, 'first');
      await events.recordLoop(run, 'checks', 1, 'second');
      await events.recordLoop(run, 'merge-watch', 1, 'watch');

      const read = async () => ({
        run: await data.query(
          `SELECT spent_usd, tokens, active_ms, cpu_peak, mem_peak, returns FROM runs WHERE id = $1`,
          [run.id],
        ),
        turn: await data.query(`SELECT usd, tokens_in, tokens_out FROM backlog_turns WHERE turn_key = 'turn-1'`),
        visits: await data.query(`SELECT usd, tokens_in, tokens_out, report_ms FROM step_stats ORDER BY id`),
      });
      const written = await read();
      expect(written.run[0]).toMatchObject({ spent_usd: 1.875, tokens: 130, cpu_peak: 40, mem_peak: 900, returns: 2 });
      expect(written.turn[0]).toEqual({ usd: 0.125, tokens_in: 30, tokens_out: 22 });
      await data.transaction(async (manager) => {
        await recountRuns(manager, 'all');
        await recountTurns(manager, 'all');
      });
      expect(await read()).toEqual(written);
    } finally {
      await db.close();
    }
  });
});
