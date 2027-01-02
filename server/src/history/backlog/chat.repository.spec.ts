import type { StartOffer } from '../../contract/backlog/chat';
import { DataSource } from 'typeorm';
import { meterDatabase } from '../../api/database-meter.spec-helpers';
import { measureStatements } from '../../testing/query-count.spec-helpers';
import { queryPlan } from '../database/query-plan.spec-helpers';
import { BacklogMessageEntity } from './planner.entities';
import { changeMessageTotal } from './rows/message-total';
import { FigureReads } from '../kept-figures/figure-reads';
import { plannerDatabase } from '../../pipeline/backlog/planner/planner.spec-helpers';

async function withPlanner(body: (db: Awaited<ReturnType<typeof plannerDatabase>>) => Promise<void>): Promise<void> {
  const db = await plannerDatabase();
  try {
    await body(db);
  } finally {
    await db.close();
  }
}

function turn(backlogId: number, turnKey: string, status: 'running' | 'applied' | 'done' | 'failed' | 'waiting') {
  return { backlogId, turnKey, status, reason: '', nextTryAt: null, createdAt: '2026-11-12T10:00:00Z' };
}

describe('BacklogChatRepository', () => {
  it('keeps the usd and tokens of a turn that a save of its row updates', () =>
    withPlanner(async (db) => {
      const id = await db.addBacklog();
      await db.chat.saveTurn({ ...turn(id, 'a', 'running'), usd: 1.5, tokensIn: 7, tokensOut: 3 });
      const stored = (await db.chat.findTurn('a'))!;
      const saved = await db.chat.saveTurn({ ...stored, status: 'done', usd: 0, tokensIn: 0, tokensOut: 0 });
      expect(saved).toMatchObject({ status: 'done', usd: 1.5, tokensIn: 7, tokensOut: 3 });
      expect(await db.chat.findTurn('a')).toMatchObject({ status: 'done', usd: 1.5, tokensIn: 7, tokensOut: 3 });
    }));

  it("keeps a person's backlog message as one person message of its backlog, once per key", () =>
    withPlanner(async (db) => {
      const id = await db.addBacklog();
      const reads = db.app.get(FigureReads);
      const day = db.clock.iso().slice(0, 10);

      const first = await db.chat.addPersonMessage(id, 'plan it', 'm1', []);
      const again = await db.chat.addPersonMessage(id, 'plan it', 'm1', []);

      expect(first).not.toBeNull();
      expect(again).toBeNull();
      const quarters = await reads.quarters({ from: day, to: day, tzOffset: 0, unit: 'day' });
      expect(quarters.map(({ backlogId, personMessages }) => [backlogId, personMessages])).toEqual([[id, 1]]);
      const totals = await reads.totals(['all', `backlog:${id}`]);
      expect(totals.map(({ scope, personMessages }) => [scope, personMessages])).toEqual([
        ['all', 1],
        [`backlog:${id}`, 1],
      ]);
    }));

  describe('finishLaunch', () => {
    const planner = async (db: Awaited<ReturnType<typeof plannerDatabase>>) => {
      const reads = db.app.get(FigureReads);
      const from = db.clock.iso().slice(0, 10);
      const rows = await reads.quarters({ from, to: '2999-01-01', tzOffset: 0, unit: 'day' });
      return rows
        .filter(({ step }) => step === 'Backlog planner')
        .map(({ at, model, usd, tokensIn, tokensOut, visits }) => ({ at, model, usd, tokensIn, tokensOut, visits }));
    };

    it('adds the spend of a turn whose first finish is written to its quarter under its agent', () =>
      withPlanner(async (db) => {
        const id = await db.addBacklog();
        await db.chat.saveTurn({ ...turn(id, 'a', 'running'), usd: 1.5, tokensIn: 100, tokensOut: 20 });
        const before = (await db.chat.findTurn('a'))!;

        const saved = await db.chat.finishLaunch(before, {
          status: 'done',
          runtime: 'claude',
          model: 'm1',
          effort: 'high',
        });

        expect(saved).toMatchObject({ status: 'done', finishedAt: db.clock.iso(), usd: 1.5 });
        expect(await planner(db)).toEqual([
          { at: expect.any(String), model: 'm1', usd: 1.5, tokensIn: 100, tokensOut: 20, visits: 1 },
        ]);
      }));

    it('moves the turn to the quarter and agent of its last finish, with the spend it has by then, and counts it once', () =>
      withPlanner(async (db) => {
        const id = await db.addBacklog();
        await db.chat.saveTurn({ ...turn(id, 'a', 'running'), usd: 1.5, tokensIn: 100, tokensOut: 20 });
        const first = await db.chat.finishLaunch((await db.chat.findTurn('a'))!, { runtime: 'claude', model: 'm1' });
        await db.app.get(DataSource).query('UPDATE backlog_turns SET usd = 2 WHERE turn_key = $1', ['a']);
        db.clock.advance(3_600_000);

        await db.chat.finishLaunch(first, { runtime: 'claude', model: 'm2' });

        const rows = await planner(db);
        expect(rows.find(({ model }) => model === 'm1')).toMatchObject({ usd: 0, tokensIn: 0, tokensOut: 0 });
        expect(rows.find(({ model }) => model === 'm2')).toMatchObject({ usd: 2, tokensIn: 100, tokensOut: 20 });
        expect(rows.reduce((sum, row) => sum + row.usd, 0)).toBe(2);
        expect(rows.find(({ model }) => model === 'm1')?.visits).toBe(0);
        expect(rows.find(({ model }) => model === 'm2')?.visits).toBe(1);
      }));

    it('keeps one visit for a turn finished twice, in the quarter of its last finish', () =>
      withPlanner(async (db) => {
        const id = await db.addBacklog();
        await db.chat.saveTurn({ ...turn(id, 'a', 'running'), usd: 1.5, tokensIn: 100, tokensOut: 20 });
        const first = await db.chat.finishLaunch((await db.chat.findTurn('a'))!, { runtime: 'claude', model: 'm1' });
        db.clock.advance(3_600_000);

        await db.chat.finishLaunch(first, { runtime: 'claude', model: 'm1' });

        const rows = await planner(db);
        expect(rows.reduce((sum, row) => sum + row.visits, 0)).toBe(1);
        expect(rows.filter((row) => row.visits === 1).map((row) => row.at)).toEqual([
          rows.map((row) => row.at).sort()[rows.length - 1],
        ]);
      }));

    it('adds no visit for a turn that named no model and spent nothing', () =>
      withPlanner(async (db) => {
        const id = await db.addBacklog();
        await db.chat.saveTurn(turn(id, 'a', 'running'));

        await db.chat.finishLaunch((await db.chat.findTurn('a'))!, { status: 'failed' });

        expect((await planner(db)).reduce((sum, row) => sum + row.visits, 0)).toBe(0);
      }));

    it('takes out what the last finish put in, not the spend a turn that runs again has grown to since', () =>
      withPlanner(async (db) => {
        const id = await db.addBacklog();
        await db.chat.saveTurn({ ...turn(id, 'a', 'running'), usd: 1.5, tokensIn: 100, tokensOut: 20 });
        await db.chat.finishLaunch((await db.chat.findTurn('a'))!, { runtime: 'claude', model: 'm1' });
        await db.app
          .get(DataSource)
          .query('UPDATE backlog_turns SET usd = 2, tokens_in = 130 WHERE turn_key = $1', ['a']);
        db.clock.advance(3_600_000);

        await db.chat.finishLaunch((await db.chat.findTurn('a'))!, { runtime: 'claude', model: 'm2' });

        const rows = await planner(db);
        expect(rows.find(({ model }) => model === 'm1')).toMatchObject({ usd: 0, tokensIn: 0, tokensOut: 0 });
        expect(rows.find(({ model }) => model === 'm2')).toMatchObject({ usd: 2, tokensIn: 130, tokensOut: 20 });
      }));

    it('never changes the scope totals', () =>
      withPlanner(async (db) => {
        const id = await db.addBacklog();
        await db.chat.saveTurn({ ...turn(id, 'a', 'running'), usd: 1.5, tokensIn: 100, tokensOut: 20 });

        await db.chat.finishLaunch((await db.chat.findTurn('a'))!, { runtime: 'claude', model: 'm1' });

        expect(await db.app.get(FigureReads).totals(['all', `backlog:${id}`])).toEqual([]);
      }));
  });

  it('writes a message once per key', () =>
    withPlanner(async (db) => {
      const id = await db.addBacklog();
      const file = { id: 'a'.repeat(32), name: 'shot.png', size: 3 };
      expect(await db.chat.addPersonMessage(id, 'plan it', 'm1', [file])).toMatchObject({
        author: 'person',
        text: 'plan it',
        attachments: [file],
      });
      expect(await db.chat.addPersonMessage(id, 'plan it again', 'm1', [])).toBeNull();
      const { messages } = await db.chat.lastMessages(id, 10);
      expect(messages.map((message) => message.text)).toEqual(['plan it']);
    }));

  it('reads a stored message back with its files, and every other message with none', () =>
    withPlanner(async (db) => {
      const id = await db.addBacklog();
      const file = { id: 'b'.repeat(32), name: 'shot.png', size: 3 };
      await db.chat.addPersonMessage(id, 'with file', 'm1', [file]);
      await db.chat.addPersonMessage(id, 'plain', 'm2', []);
      await db.backlogs.transaction(async (writers) => {
        await writers.addMessage({ ...planned(id), messageKey: 'p1' });
      });

      const { messages } = await db.chat.lastMessages(id, 10);
      expect(messages.map((message) => message.attachments)).toEqual([[file], [], []]);
      await db.chat.takeInto(id, 'turn-1');
      expect((await db.chat.itemsOfTurn('turn-1')).messages.map((message) => message.attachments)).toEqual([
        [file],
        [],
      ]);
    }));

  it('reads the task starts a planner message offers back, drops a stored milestone offer, and gives a person message none', () =>
    withPlanner(async (db) => {
      const id = await db.addBacklog();
      const stored = [{ milestone: 2 }, { task: 'add-login' }] as unknown as StartOffer[];
      await db.chat.addPersonMessage(id, 'plain', 'm1', []);
      await db.backlogs.transaction(async (writers) => {
        await writers.addMessage({ ...planned(id), messageKey: 'p1', offers: stored });
      });

      const { messages } = await db.chat.lastMessages(id, 10);
      expect(messages.map((message) => message.offers)).toEqual([[], [{ task: 'add-login' }]]);
    }));

  it('gives every waiting message and event to one turn together', () =>
    withPlanner(async (db) => {
      const id = await db.addBacklog();
      await db.addMessage(id, 'first');
      await db.addMessage(id, 'second');
      await db.addEvent(id, 'task-merged:a');
      const taken = await db.chat.takeInto(id, 'turn-1');
      expect(taken.messages.map((message) => message.text)).toEqual(['first', 'second']);
      expect(taken.events.map((event) => event.eventKey)).toEqual(['task-merged:a']);
      expect((await db.chat.waitingItems(id)).messages).toEqual([]);
      expect(await db.chat.backlogsWithWaitingWork()).toEqual([]);
      expect((await db.chat.itemsOfTurn('turn-1')).events).toHaveLength(1);
    }));

  it('takes what came after a first take into the same turn and keeps what it took before', () =>
    withPlanner(async (db) => {
      const id = await db.addBacklog();
      await db.addMessage(id, 'first');
      await db.chat.takeInto(id, 'turn-1');
      await db.addMessage(id, 'second');
      await db.addEvent(id, 'task-merged:a');

      const taken = await db.chat.takeInto(id, 'turn-1');

      expect(taken.messages.map((message) => message.text)).toEqual(['first', 'second']);
      expect(taken.events.map((event) => event.eventKey)).toEqual(['task-merged:a']);
      expect(await db.chat.backlogsWithWaitingWork()).toEqual([]);
    }));

  it('does not wake a backlog for the record of an action, and gives it to no turn', () =>
    withPlanner(async (db) => {
      const id = await db.addBacklog();
      await db.addEvent(id, 'action:1', 'action', { action: 'add tasks' });
      expect(await db.chat.backlogsWithWaitingWork()).toEqual([]);
      expect((await db.chat.waitingItems(id)).events).toEqual([]);
      expect((await db.chat.takeInto(id, 'turn-1')).events).toEqual([]);
    }));

  it('keeps the items of a failed turn with it until Resume, and takes only the new ones', () =>
    withPlanner(async (db) => {
      const id = await db.addBacklog();
      await db.addMessage(id, 'first');
      await db.addEvent(id, 'task-merged:a');
      await db.chat.takeInto(id, 'turn-1');
      await db.chat.saveTurn(turn(id, 'turn-1', 'failed'));
      await db.addMessage(id, 'second');

      const waiting = await db.chat.waitingItems(id);
      expect(waiting.messages.map((message) => message.text)).toEqual(['second']);
      expect(waiting.events).toEqual([]);
      expect(await db.chat.backlogsWithWaitingWork()).toEqual([id]);

      const taken = await db.chat.takeInto(id, 'turn-2');
      expect(taken.messages.map((message) => message.text)).toEqual(['second']);
      const kept = await db.chat.itemsOfTurn('turn-1');
      expect(kept.messages.map((message) => message.text)).toEqual(['first']);
      expect(kept.events).toHaveLength(1);
    }));

  it('gives the items of the named failed turns to the new turn together with the waiting ones', () =>
    withPlanner(async (db) => {
      const id = await db.addBacklog();
      await db.addMessage(id, 'first');
      await db.addEvent(id, 'task-merged:a');
      await db.chat.takeInto(id, 'turn-1');
      await db.chat.saveTurn(turn(id, 'turn-1', 'failed'));
      await db.addMessage(id, 'second');

      const waiting = await db.chat.waitingItems(id, ['turn-1']);
      expect(waiting.messages.map((message) => message.text)).toEqual(['first', 'second']);
      expect(waiting.events.map((event) => event.eventKey)).toEqual(['task-merged:a']);
      expect(await db.chat.backlogsWithWaitingWork()).toEqual([id]);

      const taken = await db.chat.takeInto(id, 'turn-2', ['turn-1']);
      expect(taken.messages.map((message) => message.text)).toEqual(['first', 'second']);
      expect(taken.events.map((event) => event.eventKey)).toEqual(['task-merged:a']);
      const kept = await db.chat.itemsOfTurn('turn-1');
      expect(kept.messages).toEqual([]);
      expect(kept.events).toEqual([]);
    }));

  it('reads the last messages in order with the count of older ones', () =>
    withPlanner(async (db) => {
      const id = await db.addBacklog();
      for (const text of ['one', 'two', 'three', 'four']) await db.addMessage(id, text);
      const recent = await db.chat.lastMessages(id, 2);
      expect(recent.messages.map((message) => message.text)).toEqual(['three', 'four']);
      expect(recent.older).toBe(2);
    }));

  it('lists turns by status and finds a turn by its key', () =>
    withPlanner(async (db) => {
      const id = await db.addBacklog();
      await db.chat.saveTurn(turn(id, 'a', 'running'));
      const saved = await db.chat.saveTurn(turn(id, 'b', 'done'));
      await db.chat.saveTurn({ ...turn(id, 'c', 'waiting'), nextTryAt: '2026-11-12T11:00:00Z' });
      await db.chat.saveTurn({ ...saved, status: 'applied' });
      const open = await db.chat.turnsByStatus(['running', 'applied', 'waiting']);
      expect(open.map((row) => row.turnKey)).toEqual(['a', 'b', 'c']);
      expect((await db.chat.findTurn('c'))?.nextTryAt).toBe('2026-11-12T11:00:00Z');
      expect(await db.chat.findTurn('none')).toBeNull();
    }));

  it('keeps the digest of the brief a turn started on', () =>
    withPlanner(async (db) => {
      const id = await db.addBacklog();
      await db.chat.saveTurn({ ...turn(id, 'a', 'done'), inputDigest: 'abc' });
      await db.chat.saveTurn(turn(id, 'b', 'done'));
      expect((await db.chat.findTurn('a'))?.inputDigest).toBe('abc');
      expect((await db.chat.findTurn('b'))?.inputDigest).toBeNull();
    }));

  it('lists the turns of one backlog only', () =>
    withPlanner(async (db) => {
      const id = await db.addBacklog();
      await db.chat.saveTurn(turn(id, 'a', 'done'));
      await db.chat.saveTurn(turn(id + 1, 'other', 'done'));
      await db.chat.saveTurn(turn(id, 'b', 'failed'));
      expect((await db.chat.turnsOf(id)).map((row) => row.turnKey)).toEqual(['a', 'b']);
    }));

  it('gives the newest turn of one backlog by id, and null when it has none', () =>
    withPlanner(async (db) => {
      const id = await db.addBacklog();
      expect(await db.chat.lastTurnOf(id)).toBeNull();
      await db.chat.saveTurn(turn(id, 'a', 'done'));
      await db.chat.saveTurn(turn(id, 'b', 'failed'));
      await db.chat.saveTurn(turn(id + 1, 'other', 'done'));
      expect((await db.chat.lastTurnOf(id))?.turnKey).toBe('b');
    }));

  it('gives the seen state of the newest turn that has one', () =>
    withPlanner(async (db) => {
      const id = await db.addBacklog();
      expect(await db.chat.lastSeenState(id)).toBeNull();
      await db.chat.saveTurn({ ...turn(id, 'a', 'done'), seenState: 'first' });
      await db.chat.saveTurn({ ...turn(id, 'b', 'done'), seenState: 'second' });
      await db.chat.saveTurn({ ...turn(id + 1, 'other', 'done'), seenState: 'other backlog' });
      await db.chat.saveTurn(turn(id, 'c', 'failed'));
      expect((await db.chat.turnsOf(id)).map((row) => row.seenState)).toEqual(['first', 'second', null]);
      expect(await db.chat.lastSeenState(id)).toBe('second');
    }));

  it('keeps a merged task unhandled until its turn is done', () =>
    withPlanner(async (db) => {
      const id = await db.addBacklog();
      await db.addEvent(id, 'task-merged:a', 'task-merged', { slug: 'a' });
      await db.addEvent(id, 'task-merged:b', 'task-merged', { slug: 'b' });
      expect((await db.chat.unhandledMergedSlugsOf([id])).get(id)).toEqual(['a', 'b']);

      await db.chat.takeInto(id, 'turn-1');
      const saved = await db.chat.saveTurn(turn(id, 'turn-1', 'applied'));
      expect((await db.chat.unhandledMergedSlugsOf([id])).get(id)).toEqual(['a', 'b']);

      await db.chat.saveTurn({ ...saved, status: 'done' });
      expect((await db.chat.unhandledMergedSlugsOf([id])).get(id)).toEqual([]);
    }));

  it('gives the unhandled merged slugs of each backlog from one statement', () =>
    withPlanner(async (db) => {
      const first = await db.addBacklog('first');
      const second = await db.addBacklog('second');
      const idle = await db.addBacklog('idle');
      await db.addEvent(first, 'task-merged:a', 'task-merged', { slug: 'a' });
      await db.chat.takeInto(first, 'turn-1');
      await db.chat.saveTurn(turn(first, 'turn-1', 'applied'));
      await db.addEvent(first, 'task-merged:c', 'task-merged', { slug: 'c' });
      await db.addEvent(second, 'task-merged:b', 'task-merged', { slug: 'b' });
      // A done turn of the other backlog handles nothing of the first.
      await db.chat.takeInto(second, 'turn-2');
      await db.chat.saveTurn(turn(second, 'turn-2', 'done'));

      const { result, statements } = await meterDatabase(db.app.get(DataSource)).measure(() =>
        db.chat.unhandledMergedSlugsOf([first, second, idle]),
      );

      expect(statements).toBe(1);
      expect([...result]).toEqual([
        [first, ['a', 'c']],
        [second, []],
        [idle, []],
      ]);
    }));

  it("keeps a failed turn's merged task unhandled, and leaves out the ones of a done turn", () =>
    withPlanner(async (db) => {
      const id = await db.addBacklog();
      await db.addEvent(id, 'task-merged:a', 'task-merged', { slug: 'a' });
      await db.chat.takeInto(id, 'turn-1');
      await db.chat.saveTurn(turn(id, 'turn-1', 'failed'));
      await db.addEvent(id, 'task-merged:b', 'task-merged', { slug: 'b' });
      await db.chat.takeInto(id, 'turn-2', ['turn-1']);
      await db.chat.saveTurn(turn(id, 'turn-2', 'done'));
      await db.addEvent(id, 'task-merged:c', 'task-merged', { slug: 'c' });
      await db.addEvent(id, 'action:1', 'action', { action: 'add tasks' });
      expect((await db.chat.unhandledMergedSlugsOf([id])).get(id)).toEqual(['c']);

      await db.addEvent(id, 'task-merged:d', 'task-merged', { slug: 'd' });
      await db.chat.takeInto(id, 'turn-3');
      await db.chat.saveTurn(turn(id, 'turn-3', 'failed'));
      expect((await db.chat.unhandledMergedSlugsOf([id])).get(id)).toEqual(['c', 'd']);
    }));

  it('reads the unhandled merged slugs and the waiting work on the indexes of what is still open', () =>
    withPlanner(async (db) => {
      const id = await db.addBacklog();
      await db.addMessage(id, 'first');
      await db.addEvent(id, 'task-merged:a', 'task-merged', { slug: 'a' });
      await db.chat.takeInto(id, 'turn-1');
      await db.chat.saveTurn(turn(id, 'turn-1', 'failed'));
      await db.addEvent(id, 'task-merged:b', 'task-merged', { slug: 'b' });
      await db.addMessage(id, 'second');
      const dataSource = db.app.get(DataSource);
      const planned = async (read: () => Promise<unknown>) => {
        const { counted } = await measureStatements(dataSource, read);
        return Promise.all(counted.map(({ text, values }) => queryPlan(dataSource, text, values)));
      };

      const merged = await planned(() => db.chat.unhandledMergedSlugsOf([id]));
      expect(merged).toHaveLength(1);
      expect(merged[0].indexes).toEqual(
        expect.arrayContaining(['IDX_backlog_turns_open', 'IDX_backlog_events_waiting']),
      );
      expect(merged[0].sequentialScans).toEqual([]);

      const waiting = await planned(() => db.chat.backlogsWithWaitingWork());
      expect(waiting.flatMap((plan) => plan.indexes).sort()).toEqual([
        'IDX_backlog_events_waiting',
        'IDX_backlog_messages_waiting',
      ]);
      expect(waiting.flatMap((plan) => plan.sequentialScans)).toEqual([]);
    }));

  it('says how many older messages it leaves out from the kept total, after messages are added and after one is removed', () =>
    withPlanner(async (db) => {
      const id = await db.addBacklog();
      const other = await db.addBacklog('other');
      for (const text of ['one', 'two', 'three', 'four']) await db.addMessage(id, text);
      await db.addMessage(other, 'elsewhere');
      expect(await db.chat.lastMessages(id, 3)).toMatchObject({ older: 1 });
      expect((await db.chat.lastMessages(id, 3)).messages.map((message) => message.text)).toEqual([
        'two',
        'three',
        'four',
      ]);

      await db.addMessage(id, 'five');
      expect((await db.chat.lastMessages(id, 3)).older).toBe(2);

      const dataSource = db.app.get(DataSource);
      await dataSource.transaction(async (manager) => {
        await manager.delete(BacklogMessageEntity, {
          backlogId: id,
          messageKey: (await db.chat.lastMessages(id, 5)).messages[0].messageKey,
        });
        await changeMessageTotal(manager, id, -1);
      });
      expect(await db.chat.lastMessages(id, 3)).toMatchObject({ older: 1 });
      expect((await db.chat.lastMessages(id, 9)).older).toBe(0);
      expect((await db.chat.lastMessages(other, 3)).older).toBe(0);
      expect(await db.chat.lastMessages(await db.addBacklog('quiet'), 3)).toEqual({ messages: [], older: 0 });
    }));

  it('lets reads inside a transaction see its writes', () =>
    withPlanner(async (db) => {
      const id = await db.addBacklog();
      await db.backlogs.transaction(async (writers) => {
        await writers.saveMilestone({
          backlogId: id,
          number: 1,
          title: 'First',
          goal: 'g',
          status: 'queued',
          createdAt: db.clock.iso(),
        });
        await writers.addDecision({ backlogId: id, text: 'use x', who: 'planner', createdAt: db.clock.iso() });
        expect((await writers.milestones(id)).map((row) => row.title)).toEqual(['First']);
        expect((await writers.decisions(id)).map((row) => row.text)).toEqual(['use x']);
        expect((await writers.findBacklog('alpha'))?.id).toBe(id);
        expect(await writers.tasks(id)).toEqual([]);
        expect(await writers.addMessage({ ...planned(id), messageKey: 'p1' })).toBe(true);
        expect(await writers.addMessage({ ...planned(id), messageKey: 'p1' })).toBe(false);
      });
      expect((await db.chat.lastMessages(id, 5)).messages.map((message) => message.author)).toEqual(['planner']);
    }));

  describe('milestonePersonMessages', () => {
    /** Gives the message stored under `key` the turn and the time the spec needs. */
    const place = (db: Awaited<ReturnType<typeof plannerDatabase>>, key: string, turnKey: string | null, at: string) =>
      db.app
        .get(DataSource)
        .query('UPDATE backlog_messages SET turn = $2, created_at = $3 WHERE message_key = $1', [key, turnKey, at]);

    it('gives the message of the proposing turn and every later one of the person whole, beyond twenty, and no other', () =>
      withPlanner(async (db) => {
        const id = await db.addBacklog();
        await db.backlogs.saveMilestone({
          backlogId: id,
          number: 1,
          title: 'M1',
          goal: '',
          status: 'active',
          proposedTurn: 'turn-1',
          createdAt: '2026-11-12T10:00:00.000Z',
        });
        const long = 'x'.repeat(5000);
        await db.chat.addPersonMessage(id, 'before', 'before', []);
        await place(db, 'before', 'turn-0', '2026-11-12T08:00:00.000Z');
        for (let index = 0; index < 60; index += 1) {
          await db.chat.addPersonMessage(id, `older ${index}`, `older-${index}`, []);
          await place(db, `older-${index}`, 'turn-0', '2026-11-12T07:00:00.000Z');
        }
        await db.chat.addPersonMessage(id, long, 'asked', []);
        await place(db, 'asked', 'turn-1', '2026-11-12T09:59:00.000Z');
        await db.backlogs.saveTurn(turn(id, 'turn-1', 'done'));
        await db.backlogs.transaction((writers) =>
          writers.addMessage({
            backlogId: id,
            messageKey: 'planner',
            author: 'planner',
            kind: 'message',
            text: 'planner words',
            turn: 'turn-1',
            attachments: [],
            offers: [],
            createdAt: '2026-11-12T10:00:00.000Z',
          }),
        );
        for (let index = 0; index < 25; index += 1) {
          await db.chat.addPersonMessage(id, `later ${index}`, `later-${index}`, []);
          await place(db, `later-${index}`, 'turn-2', `2026-11-12T11:${String(index).padStart(2, '0')}:00.000Z`);
        }

        const found = await db.chat.milestonePersonMessages(id, 1);

        expect(found).toHaveLength(26);
        expect(found[0].text).toBe(long);
        expect(found[25].text).toBe('later 24');
        expect(found.every((message) => message.author === 'person')).toBe(true);

        const dataSource = db.app.get(DataSource);
        await dataSource.query('ANALYZE backlog_messages');
        const { counted } = await measureStatements(dataSource, () => db.chat.milestonePersonMessages(id, 1));
        expect(counted).toHaveLength(3);
        for (const statement of counted.filter(({ text }) => text.includes('FROM "backlog_messages"'))) {
          const plan = await queryPlan(dataSource, statement.text, statement.values);
          expect(plan.sequentialScans).toEqual([]);
          // The messages older than the milestone are never visited: a range reads only the rows it returns.
          expect(plan.visited).toBeLessThanOrEqual(found.length);
        }
      }));

    it('gives a milestone made on the page the messages since it was made', () =>
      withPlanner(async (db) => {
        const id = await db.addBacklog();
        await db.backlogs.saveMilestone({
          backlogId: id,
          number: 1,
          title: 'M1',
          goal: '',
          status: 'active',
          createdAt: '2026-11-12T10:00:00.000Z',
        });
        await db.chat.addPersonMessage(id, 'earlier', 'earlier', []);
        await place(db, 'earlier', 'turn-0', '2026-11-12T09:00:00.000Z');
        await db.chat.addPersonMessage(id, 'since', 'since', []);
        await place(db, 'since', 'turn-2', '2026-11-12T10:30:00.000Z');

        expect((await db.chat.milestonePersonMessages(id, 1)).map((message) => message.text)).toEqual(['since']);
      }));
  });
});

function planned(backlogId: number) {
  return {
    backlogId,
    messageKey: '',
    author: 'planner' as const,
    kind: 'message' as const,
    text: 'here is a plan',
    turn: 'turn-1',
    attachments: [],
    offers: [],
    createdAt: '2026-11-12T10:00:00Z',
  };
}
