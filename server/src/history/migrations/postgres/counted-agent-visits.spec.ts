import { DataSource } from 'typeorm';
import { plannerDatabase } from '../../../pipeline/backlog/planner/planner.spec-helpers';
import { AgentCallRepository } from '../../agent-calls/agent-call.repository';
import { DocumentRepository } from '../../documents/document.repository';
import { KeptNeedsRepository } from '../../stats/kept-needs.repository';
import { RunEntity } from '../../entities';
import { repositoryPaidCall, repositoryVisit } from '../../repository.spec-helpers';
import type { VisitDraft } from '../../visits/visit';
import { insertVisit, LIMIT_VISIT, tablesOf } from '../../visits/visit-insert';
import { CountedAgentVisits1801600000000 } from './1801600000000-counted-agent-visits';

const AT = '2026-11-04T10:00:00.000Z';

describe('CountedAgentVisits1801600000000', () => {
  it('fills what the visit writer keeps, leaves the planner row as the turn writer keeps it, and does so again on a second run', async () => {
    const db = await plannerDatabase();
    try {
      const data = db.app.get(DataSource);
      const saved = await data.getRepository(RunEntity).save({
        key: 'counted',
        status: 'running',
        currentStep: 'implement',
        runtime: 'claude',
        codeHost: '',
        createdAt: AT,
        updatedAt: AT,
        backlogId: 1,
      } as Partial<RunEntity> as RunEntity);
      const store = (draft: Partial<VisitDraft>) =>
        data.transaction((manager) =>
          insertVisit(
            tablesOf(manager),
            db.app.get(AgentCallRepository),
            db.app.get(DocumentRepository),
            db.app.get(KeptNeedsRepository),
            saved,
            { ...repositoryVisit(), document: null, durationMs: 10, runtime: '', finishedAt: AT, ...draft },
            null,
          ),
        );
      const paid = await repositoryPaidCall(db.app, { runKey: saved.key }, 1);
      const idle = { model: null, tokensIn: 0, tokensOut: 0, usd: 0 };
      // An agent visit and a limited launch that ran no agent share one quarter row.
      await store({ step: 'implement', ...idle, durationMs: 40, callIds: [paid] });
      await store({ step: 'implement', ...idle, ...LIMIT_VISIT });
      await store({ step: 'review', ...LIMIT_VISIT });
      await store({ step: 'checks', ...idle });
      const backlogId = await db.addBacklog();
      await db.chat.saveTurn({
        backlogId,
        turnKey: 'turn',
        status: 'running',
        reason: '',
        nextTryAt: null,
        createdAt: AT,
        usd: 1,
        tokensIn: 5,
        tokensOut: 1,
      });
      await db.chat.finishLaunch((await db.chat.findTurn('turn'))!, {
        status: 'done',
        runtime: 'claude',
        model: 'm1',
      });

      const kept = async () =>
        (
          await data.query<{ step: string; visits: string; agent_visits: string; agent_ms_of_agents: string }[]>(
            `SELECT step, visits, agent_visits, agent_ms_of_agents FROM figure_quarters ORDER BY step, runtime, model`,
          )
        ).map((row) => [row.step, Number(row.visits), Number(row.agent_visits), Number(row.agent_ms_of_agents)]);
      const written = await kept();
      await data.query(
        `UPDATE figure_quarters SET agent_visits = 7, agent_ms_of_agents = 7 WHERE step <> 'Backlog planner'`,
      );

      for (let round = 0; round < 2; round++) {
        const runner = data.createQueryRunner();
        await new CountedAgentVisits1801600000000().up(runner);
        await runner.release();
        expect(await kept()).toEqual(written);
      }
      expect(written).toEqual([
        ['Backlog planner', 1, 1, 0],
        ['checks', 1, 0, 0],
        ['implement', 2, 1, 40],
        ['review', 1, 0, 0],
      ]);
    } finally {
      await db.close();
    }
  });
});
