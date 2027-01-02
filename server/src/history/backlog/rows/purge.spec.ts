import { DataSource } from 'typeorm';
import { AgentCallRepository } from '../../agent-calls/agent-call.repository';
import { seedTurnCall } from '../../agent-calls/agent-call.spec-helpers';
import { ChecksBaselineEntity } from '../../checks-figures/checks-baseline.entity';
import { ChecksReportEntity } from '../../checks-figures/checks-report.entity';
import { rows } from '../../database/raw-query';
import { transaction } from '../../database/transaction';
import { PLANNER_STEP } from '../../../contract/steps/steps';
import { addToQuarter, addToTotals, scopesOf } from '../../kept-figures/figure-writes';
import { AgentStepEntity } from '../../visits/agent-step.entity';
import { NOW, seedBacklog, task, withBacklogs } from '../backlog.repository.spec-helpers';
import type { BacklogRepository } from '../backlog.repository';
import type { repositoryDatabase } from '../../repository.spec-helpers';

type Database = Awaited<ReturnType<typeof repositoryDatabase>>;

/** The planner chat key of a backlog, as the planner names it. */
const chatOf = (backlogId: number) => `backlog-${backlogId}-planner`;

/** Writes one planner turn with a finished call, its agent step, its chat message, its checks rows and its figures. */
async function seedPlanner(
  backlogs: BacklogRepository,
  db: Database,
  backlogId: number,
  milestoneId: number,
  turn: string,
) {
  await backlogs.saveTurn({
    backlogId,
    turnKey: turn,
    status: 'done',
    reason: '',
    nextTryAt: null,
    createdAt: NOW,
    milestoneId,
    usd: 0,
    tokensIn: 0,
    tokensOut: 0,
  });
  await seedTurnCall(db.app.get(AgentCallRepository), { turnKey: turn, usd: 0.5, input: 10, output: 5 });
  await db.app.get(DataSource).manager.insert(AgentStepEntity, {
    ownerKey: turn,
    step: PLANNER_STEP,
    updatedAt: NOW,
  });
  await db.app.get(DataSource).manager.insert(AgentStepEntity, {
    ownerKey: chatOf(backlogId),
    step: PLANNER_STEP,
    updatedAt: NOW,
  });
  await backlogs.addMessage({
    backlogId,
    messageKey: `m-${turn}`,
    author: 'person',
    kind: 'message',
    text: 'Plan it',
    proposes: null,
    turn: null,
    attachments: [],
    offers: [],
    createdAt: NOW,
  });
  await backlogs.recordEvent(backlogId, `main-${turn}`, 'main-red', { repository: 'web' });
  await backlogs.addDecision({ backlogId, text: 'Use SQLite', who: 'ada', createdAt: NOW });
  await db.app.get(DataSource).manager.insert(ChecksReportEntity, {
    backlogId,
    repository: 'web',
    eventKey: `checks-${turn}`,
    report: '{}',
    createdAt: NOW,
  });
  await db.app.get(DataSource).manager.insert(ChecksBaselineEntity, {
    backlogId,
    repository: 'web',
    lowestMs: 1,
    sinceTask: null,
    lastRunKey: null,
    slowerKey: null,
    updatedAt: NOW,
  });
}

/** Adds the figures of a backlog's planner and chat to its quarter row and to its scopes, as the writers do. */
function addFigures(db: Database, backlogId: number, milestoneId: number, usd: number) {
  return transaction(db.app.get(DataSource), async (manager) => {
    const split = { backlogId, milestoneId, step: PLANNER_STEP, runtime: 'claude', model: 'm', effort: '' };
    await addToQuarter(manager, NOW, split, { usd, tokensIn: 3, visits: 1, agentVisits: 1, personMessages: 2 });
    await addToTotals(manager, scopesOf(backlogId, milestoneId), { plannerUsd: usd, tokens: 3, personMessages: 2 });
  });
}

/** The rows that name a backlog or its milestone, as counts by table: none is left once it is purged. */
async function heldBy(
  db: Database,
  backlogId: number,
  milestoneId: number,
  turn: string,
): Promise<Record<string, number>> {
  const manager = db.app.get(DataSource).manager;
  const count = async (sql: string, params: Record<string, unknown>) =>
    Number((await rows<{ n: number }>(manager, `SELECT COUNT(*) AS n FROM ${sql}`, params))[0].n);
  return {
    backlogs: await count('backlogs WHERE id = :backlogId', { backlogId }),
    milestones: await count('backlog_milestones WHERE backlog_id = :backlogId', { backlogId }),
    requirements: await count('backlog_requirements WHERE milestone_id = :milestoneId', { milestoneId }),
    decisions: await count('backlog_decisions WHERE backlog_id = :backlogId', { backlogId }),
    events: await count('backlog_events WHERE backlog_id = :backlogId', { backlogId }),
    messages: await count('backlog_messages WHERE backlog_id = :backlogId', { backlogId }),
    messageTotals: await count('backlog_message_totals WHERE backlog_id = :backlogId', { backlogId }),
    turns: await count('backlog_turns WHERE backlog_id = :backlogId', { backlogId }),
    checksReports: await count('checks_reports WHERE backlog_id = :backlogId', { backlogId }),
    checksBaselines: await count('checks_baselines WHERE backlog_id = :backlogId', { backlogId }),
    quarters: await count('figure_quarters WHERE backlog_id = :backlogId', { backlogId }),
    agentSteps: await count('agent_steps WHERE owner_key IN (:turn, :chat)', { turn, chat: chatOf(backlogId) }),
    exchanges: await count('agent_exchanges WHERE turn_key = :turn OR chat_id = :chat', {
      turn,
      chat: chatOf(backlogId),
    }),
    scopes: await count(`figure_totals WHERE scope IN (:backlogScope, :itemsScope, :milestoneScope)`, {
      backlogScope: `backlog:${backlogId}`,
      itemsScope: `items:${backlogId}`,
      milestoneScope: `milestone:${milestoneId}`,
    }),
  };
}

/** The figures of one row set that another backlog's removal must leave as they were. */
async function rowsOf(db: Database, backlogId: number, scope: string) {
  const manager = db.app.get(DataSource).manager;
  return {
    events: await rows(manager, 'SELECT * FROM backlog_events WHERE backlog_id = :backlogId ORDER BY id', {
      backlogId,
    }),
    messages: await rows(manager, 'SELECT * FROM backlog_messages WHERE backlog_id = :backlogId ORDER BY id', {
      backlogId,
    }),
    quarters: await rows(manager, 'SELECT * FROM figure_quarters WHERE backlog_id = :backlogId ORDER BY id', {
      backlogId,
    }),
    scope: await rows(manager, 'SELECT * FROM figure_totals WHERE scope = :scope', { scope }),
  };
}

describe('purgeBacklog', () => {
  it('removes a marked backlog, its planner, chat, checks and figures, and leaves the other backlog and the totals as they were', () =>
    withBacklogs(async (backlogs, db) => {
      const blog = await seedBacklog(backlogs, 'blog');
      const shop = await seedBacklog(backlogs, 'shop');
      const blogMilestone = await backlogs.saveMilestone({
        backlogId: blog.id as number,
        number: 1,
        title: 'Blog',
        goal: '',
        status: 'active',
        createdAt: NOW,
      });
      const shopMilestone = await backlogs.saveMilestone({
        backlogId: shop.id as number,
        number: 1,
        title: 'Shop',
        goal: '',
        status: 'active',
        createdAt: NOW,
      });
      await db.app
        .get(DataSource)
        .query(
          `INSERT INTO backlog_requirements (milestone_id, ref, text, status) VALUES ($1, 'M1.R1', 'It sells', 'open')`,
          [shopMilestone.id],
        );
      await seedPlanner(backlogs, db, blog.id as number, blogMilestone.id as number, 'turn-blog');
      await addFigures(db, blog.id as number, blogMilestone.id as number, 1);
      const allWithoutShop = await rowsOf(db, blog.id as number, 'all');
      const blogBefore = await rowsOf(db, blog.id as number, `backlog:${blog.id}`);

      await seedPlanner(backlogs, db, shop.id as number, shopMilestone.id as number, 'turn-shop');
      await addFigures(db, shop.id as number, shopMilestone.id as number, 2);
      expect(await heldBy(db, shop.id as number, shopMilestone.id as number, 'turn-shop')).toMatchObject({
        backlogs: 1,
        milestones: 1,
        requirements: 1,
        turns: 1,
        checksReports: 1,
        checksBaselines: 1,
        agentSteps: 2,
      });

      await backlogs.markDeleting((await backlogs.storedBacklog('shop'))!.record);
      await backlogs.purge((await backlogs.storedBacklog('shop'))!.record, chatOf(shop.id as number));

      const after = await heldBy(db, shop.id as number, shopMilestone.id as number, 'turn-shop');
      expect(Object.values(after).every((count) => count === 0)).toBe(true);
      expect(await rowsOf(db, blog.id as number, 'all')).toEqual(allWithoutShop);
      expect(await rowsOf(db, blog.id as number, `backlog:${blog.id}`)).toEqual(blogBefore);
      expect((await backlogs.storedBacklogs()).map((stored) => [stored.record.name, stored.deleting])).toEqual([
        ['blog', false],
      ]);
    }));

  it('refuses while a run of the backlog is stored, and removes nothing', () =>
    withBacklogs(async (backlogs) => {
      const shop = await seedBacklog(backlogs, 'shop');
      const saved = await backlogs.saveTask(task(shop.id as number, 'one'));
      const stored = await backlogs.storedBacklog('shop');

      await expect(backlogs.purge(stored!.record, chatOf(shop.id as number))).rejects.toThrow('still has a run stored');
      expect(await backlogs.storedBacklog('shop')).not.toBeNull();
      expect(await backlogs.tasks(shop.id as number)).toEqual([saved]);
    }));
});
