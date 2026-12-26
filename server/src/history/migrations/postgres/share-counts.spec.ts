import { DataSource } from 'typeorm';
import { plannerDatabase } from '../../../pipeline/backlog/planner/planner.spec-helpers';
import { AgentCallRepository } from '../../agent-calls/agent-call.repository';
import { DocumentRepository } from '../../documents/document.repository';
import { KeptNeedsRepository } from '../../stats/kept-needs.repository';
import { RunEntity } from '../../entities';
import { repositoryVisit } from '../../repository.spec-helpers';
import type { VisitDraft } from '../../visits/visit';
import { insertVisit, tablesOf } from '../../visits/visit-insert';
import { ShareCounts1801500000000 } from './1801500000000-share-counts';

const AT = '2026-11-04T10:00:00.000Z';

describe('ShareCounts1801500000000', () => {
  it('fills what the visit writer and the turn writer keep, and does so again on a second run', async () => {
    const db = await plannerDatabase();
    try {
      const data = db.app.get(DataSource);
      const run = (key: string) =>
        data.getRepository(RunEntity).save({
          key,
          status: 'running',
          currentStep: 'implement',
          runtime: 'claude',
          codeHost: '',
          createdAt: AT,
          updatedAt: AT,
          backlogId: 1,
        } as Partial<RunEntity> as RunEntity);
      const switched = await run('switched');
      const plain = await run('plain');
      await run('idle');
      const store = (saved: RunEntity, draft: Partial<VisitDraft>) =>
        data.transaction((manager) =>
          insertVisit(
            tablesOf(manager),
            db.app.get(AgentCallRepository),
            db.app.get(DocumentRepository),
            db.app.get(KeptNeedsRepository),
            saved,
            { ...repositoryVisit(), document: null, durationMs: 10, ...draft },
            null,
          ),
        );
      await store(switched, { step: 'implement', runtime: 'codex' });
      await store(switched, { step: 'check', runtime: null });
      await store(plain, { step: 'implement', runtime: '' });
      // Steps that ran only commands are visits with no agent work.
      await store(plain, { step: 'checks', runtime: '', model: null, tokensIn: 0, tokensOut: 0, usd: 0 });
      await store(plain, { step: 'checks', runtime: '', model: null, tokensIn: 0, tokensOut: 0, usd: 0 });
      const backlogId = await db.addBacklog();
      for (const [key, model] of [
        ['spent', 'm1'],
        ['again', 'm1'],
        ['none', ''],
      ]) {
        await db.chat.saveTurn({
          backlogId,
          turnKey: key,
          status: 'running',
          reason: '',
          nextTryAt: null,
          createdAt: AT,
          ...(key === 'none' ? {} : { usd: 1, tokensIn: 5, tokensOut: 1 }),
        });
        await db.chat.finishLaunch((await db.chat.findTurn(key))!, { status: 'done', runtime: 'claude', model });
      }
      const kept = async () => ({
        runtimes: Object.fromEntries(
          (await data.query<{ key: string; runtimes: string[] }[]>('SELECT key, runtimes FROM runs ORDER BY id')).map(
            (row) => [row.key, [...row.runtimes].sort()],
          ),
        ),
        visits: (
          await data.query<{ model: string; visits: string }[]>(
            `SELECT model, visits FROM figure_quarters WHERE step = 'Backlog planner' ORDER BY model`,
          )
        ).map((row) => [row.model, Number(row.visits)]),
        work: (
          await data.query<{ step: string; visits: string; agent_visits: string; agent_ms_of_agents: string }[]>(
            `SELECT step, visits, agent_visits, agent_ms_of_agents FROM figure_quarters ORDER BY step, runtime, model`,
          )
        ).map((row) => [row.step, Number(row.visits), Number(row.agent_visits), Number(row.agent_ms_of_agents)]),
      });
      const written = await kept();
      await data.query(`UPDATE runs SET runtimes = '[]'`);
      await data.query(
        `UPDATE figure_quarters SET agent_visits = 7, agent_ms_of_agents = 7 WHERE step <> 'Backlog planner'`,
      );
      await data.query(`UPDATE figure_quarters SET visits = 7, agent_visits = 7 WHERE step = 'Backlog planner'`);

      for (let round = 0; round < 2; round++) {
        const runner = data.createQueryRunner();
        await new ShareCounts1801500000000().up(runner);
        await runner.release();
        expect(await kept()).toEqual(written);
      }
      expect(written.runtimes).toEqual({ switched: ['claude', 'codex'], plain: ['claude'], idle: [] });
      expect(written.work.filter(([step]) => step === 'checks')).toEqual([['checks', 2, 0, 0]]);
      expect(
        written.work.filter(([step]) => step === 'implement').map(([, , agentVisits, ms]) => [agentVisits, ms]),
      ).toEqual([
        [1, 10],
        [1, 10],
      ]);
      expect(written.visits).toEqual([
        ['', 0],
        ['m1', 2],
      ]);
    } finally {
      await db.close();
    }
  });

  it('leaves out of the fill a turn and a visit whose time is no time, as the fill of the kept figures does', async () => {
    const db = await plannerDatabase();
    try {
      const data = db.app.get(DataSource);
      const saved = await data.getRepository(RunEntity).save({
        key: 'odd',
        status: 'running',
        currentStep: 'implement',
        runtime: 'claude',
        codeHost: '',
        createdAt: AT,
        updatedAt: AT,
      } as Partial<RunEntity> as RunEntity);
      await data.transaction((manager) =>
        insertVisit(
          tablesOf(manager),
          db.app.get(AgentCallRepository),
          db.app.get(DocumentRepository),
          db.app.get(KeptNeedsRepository),
          saved,
          { ...repositoryVisit(), document: null, durationMs: 10 },
          null,
        ),
      );
      await data.query(`UPDATE step_stats SET finished_at = 'not a time'`);
      const backlogId = await db.addBacklog();
      await db.chat.saveTurn({
        backlogId,
        turnKey: 'odd',
        status: 'done',
        reason: '',
        nextTryAt: null,
        createdAt: 'not a time',
        usd: 1,
        model: 'm1',
      });
      await data.query(`UPDATE backlog_turns SET finished_at = NULL`);

      const runner = data.createQueryRunner();
      await new ShareCounts1801500000000().up(runner);
      await runner.release();

      const [{ n }] = await data.query<{ n: string }[]>(
        `SELECT COUNT(*) AS n FROM figure_quarters WHERE agent_visits > 0 OR (step = 'Backlog planner' AND visits > 0)`,
      );
      expect(Number(n)).toBe(0);
    } finally {
      await db.close();
    }
  });
});
