import { DataSource } from 'typeorm';
import { measureStatements } from '../../../testing/query-count.spec-helpers';
import { queryPlan } from '../../database/query-plan.spec-helpers';
import { NOW, seedBacklog, withBacklogs } from '../backlog.repository.spec-helpers';
import type { BacklogRepository } from '../backlog.repository';
import type { DecisionRecord } from './decisions';

const ENDED_AT = '2026-12-30T10:00:00.000Z';

function idOf(record: DecisionRecord): number {
  return record.id as number;
}

/** Writes an old line, one with no speaker, straight to the table: the lines written before speakers were kept. */
async function oldLine(source: DataSource, backlogId: number, text: string): Promise<number> {
  const [{ id }] = await source.query<{ id: number }[]>(
    `INSERT INTO backlog_decisions (backlog_id, text, who, created_at) VALUES ($1, $2, 'ada', $3::text) RETURNING id`,
    [backlogId, text, NOW],
  );
  return id;
}

/** Writes `count` lines that have already ended, in one statement. */
async function endedLines(source: DataSource, backlogId: number, count: number): Promise<void> {
  await source.query(
    `INSERT INTO backlog_decisions (backlog_id, text, who, created_at, said_by, ended_at, end_reason)
     SELECT $1, 'ended rule ' || n, 'ada', $2::text, 'planner', $2::text, 'replaced' FROM generate_series(1, $3::int) n`,
    [backlogId, NOW, count],
  );
}

/** A planner's line, unless the test says who spoke it. */
function line(backlogs: BacklogRepository, backlogId: number, text: string, extra: Partial<DecisionRecord> = {}) {
  return backlogs.addDecision({ backlogId, text, who: 'ada', createdAt: NOW, ...extra });
}

describe('the decisions of a backlog', () => {
  it('reads the lines that hold by the holding index in one statement, with the same rows with 1,000 ended lines as with none', () =>
    withBacklogs(async (backlogs, db) => {
      const shop = (await seedBacklog(backlogs, 'shop')).id as number;
      const source = db.app.get(DataSource);
      await line(backlogs, shop, 'Use SQLite');
      const none = await backlogs.decisions(shop);
      await endedLines(source, shop, 1000);

      const { counted } = await measureStatements(source, () => backlogs.decisions(shop));
      const plan = await queryPlan(source, counted[0].text, counted[0].values);

      expect(counted).toHaveLength(1);
      expect(plan.indexes).toEqual(['IDX_backlog_decisions_holding']);
      expect(plan.sequentialScans).toEqual([]);
      expect(await backlogs.decisions(shop)).toEqual(none);
    }));

  it('reads the old lines still open by the old-line index in one statement, whatever ended lines exist', () =>
    withBacklogs(async (backlogs, db) => {
      const shop = (await seedBacklog(backlogs, 'shop')).id as number;
      const source = db.app.get(DataSource);
      const old = await oldLine(source, shop, 'Old rule');
      await endedLines(source, shop, 1000);

      const { counted } = await measureStatements(source, () => backlogs.oldDecisionCount(shop));
      const plan = await queryPlan(source, counted[0].text, counted[0].values);

      expect(counted).toHaveLength(1);
      expect(plan.indexes).toEqual(['IDX_backlog_decisions_old']);
      expect(plan.sequentialScans).toEqual([]);
      expect(await backlogs.oldDecisionCount(shop)).toEqual({ count: 1, last: old });
    }));

  it('stores the planner as the speaker by default, the person when it says so, and no speaker for an old line', () =>
    withBacklogs(async (backlogs) => {
      const shop = (await seedBacklog(backlogs, 'shop')).id as number;
      const planner = await line(backlogs, shop, 'Planner rule');
      const person = await line(backlogs, shop, 'Keep the API', { saidBy: 'person' });
      const old = await line(backlogs, shop, 'Old rule', { saidBy: null });

      expect(await backlogs.decisions(shop)).toMatchObject([
        { id: planner.id, saidBy: 'planner' },
        { id: person.id, saidBy: 'person' },
      ]);
      expect(await backlogs.oldDecisions(shop)).toMatchObject([{ id: old.id, saidBy: null, endedAt: null }]);
      expect(await backlogs.oldDecisionCount(shop)).toEqual({ count: 1, last: old.id });
    }));

  it('ends the lines it is given by id, each kept with its time and reason', () =>
    withBacklogs(async (backlogs, db) => {
      const shop = (await seedBacklog(backlogs, 'shop')).id as number;
      const source = db.app.get(DataSource);
      const person = await line(backlogs, shop, 'Keep the API', { saidBy: 'person' });
      const kept = await line(backlogs, shop, 'Use SQLite');
      const old = await oldLine(source, shop, 'Old rule');

      const ended = await backlogs.endDecisions(shop, { ids: [idOf(person), old] }, 'replaced', ENDED_AT);

      expect(ended).toMatchObject([
        { id: person.id, text: 'Keep the API', endedAt: ENDED_AT, endReason: 'replaced' },
        { id: old, text: 'Old rule', endedAt: ENDED_AT, endReason: 'replaced' },
      ]);
      expect(await backlogs.decisions(shop)).toMatchObject([{ id: kept.id, endedAt: null }]);
      expect(await backlogs.decisionsByIds(shop, [idOf(person), old])).toMatchObject([
        { text: 'Keep the API', endedAt: ENDED_AT },
        { text: 'Old rule', endedAt: ENDED_AT },
      ]);
      expect(await backlogs.endDecisions(shop, { ids: [idOf(person), old] }, 'replaced', ENDED_AT)).toEqual([]);
    }));

  it('ends the lines that hold until a milestone, and leaves the others open', () =>
    withBacklogs(async (backlogs) => {
      const shop = (await seedBacklog(backlogs, 'shop')).id as number;
      const first = await line(backlogs, shop, 'Until milestone one', { milestone: 1 });
      const later = await line(backlogs, shop, 'Until milestone two', { milestone: 2 });
      const open = await line(backlogs, shop, 'Until replaced');

      const ended = await backlogs.endDecisions(shop, { milestone: 1 }, 'milestone accepted', ENDED_AT);

      expect(ended).toMatchObject([{ id: first.id, milestone: 1, endedAt: ENDED_AT, endReason: 'milestone accepted' }]);
      expect(await backlogs.decisions(shop)).toMatchObject([{ id: later.id }, { id: open.id }]);
      expect(await backlogs.endDecisions(shop, { milestone: 1 }, 'milestone accepted', ENDED_AT)).toEqual([]);
    }));

  it('ends the old lines up to an id, and leaves the newer old lines and every holding line open', () =>
    withBacklogs(async (backlogs, db) => {
      const shop = (await seedBacklog(backlogs, 'shop')).id as number;
      const source = db.app.get(DataSource);
      const holding = await line(backlogs, shop, 'Use SQLite');
      const first = await oldLine(source, shop, 'First old rule');
      const second = await oldLine(source, shop, 'Second old rule');
      const third = await oldLine(source, shop, 'Third old rule');

      const ended = await backlogs.endDecisions(shop, { oldUpTo: second }, 'replaced', ENDED_AT);

      expect(ended).toMatchObject([
        { id: first, text: 'First old rule', endedAt: ENDED_AT },
        { id: second, text: 'Second old rule', endedAt: ENDED_AT },
      ]);
      expect(await backlogs.oldDecisions(shop)).toMatchObject([{ id: third }]);
      expect(await backlogs.decisions(shop)).toMatchObject([{ id: holding.id }]);
    }));

  it('gives the lines that hold from an id on, and leaves out the ended and the old ones', () =>
    withBacklogs(async (backlogs, db) => {
      const shop = (await seedBacklog(backlogs, 'shop')).id as number;
      const first = await line(backlogs, shop, 'One');
      await oldLine(db.app.get(DataSource), shop, 'Two');
      const second = await line(backlogs, shop, 'Three', { saidBy: 'person' });
      const ended = await line(backlogs, shop, 'Four');
      await backlogs.endDecisions(shop, { ids: [idOf(ended)] }, 'replaced', ENDED_AT);

      expect(await backlogs.decisionTail(shop, idOf(first))).toMatchObject([{ id: first.id }, { id: second.id }]);
      expect(await backlogs.decisionTail(shop, idOf(second))).toMatchObject([{ id: second.id }]);
    }));

  it('gives the newest id of any line, an ended one included', () =>
    withBacklogs(async (backlogs) => {
      const shop = (await seedBacklog(backlogs, 'shop')).id as number;
      await line(backlogs, shop, 'One');
      const newest = await line(backlogs, shop, 'Two');
      await backlogs.endDecisions(shop, { ids: [idOf(newest)] }, 'replaced', ENDED_AT);

      expect(await backlogs.lastDecisionId(shop)).toBe(newest.id);
    }));
});
