import { describe, expect, it } from 'vitest';
import type { BacklogSummary } from '@contract/backlog/backlog';
import { applyChat, applyItems } from '@contract/backlog/apply-part';
import {
  backlogChatView,
  backlogView,
  chatMessage,
  itemsPart,
  rowChanges,
  milestone,
  summaryOf,
  task,
  taskName,
} from '../../../test/fixtures/backlog-fixtures';
import { appendDecisions, applyToList } from './apply-backlog-part';

const bySlug = (row: { slug: string }): string => row.slug;
const byNumber = (row: { number: number }): string => String(row.number);

const before = {
  view: backlogView({
    milestones: [milestone(), milestone({ number: 4, title: 'Shipping', status: 'proposed' })],
    tasks: [
      task({ slug: 'one', position: 0 }),
      task({ slug: 'two', position: 1 }),
      task({ slug: 'three', position: 2 }),
    ],
    lastDecisionId: 1,
  }),
  chat: backlogChatView({
    events: [{ kind: 'action', facts: { action: 'pause' }, at: '2026-01-01T10:00:00.000Z' }],
    tasks: [taskName({ slug: 'one' })],
  }),
};

describe('applyItems', () => {
  it('gives the reloaded view for a task row that changed, one that came and one that went', () => {
    const items = itemsPart({
      tasks: rowChanges(
        [task({ slug: 'two', position: 1, step: 'implement', usd: 2 }), task({ slug: 'four', position: 3 })],
        bySlug,
        { removed: ['three'], order: ['one', 'two', 'four'] },
      ),
      milestones: rowChanges([], byNumber, { order: ['3', '4'] }),
    });

    const reloaded = backlogView({
      ...before.view,
      tasks: [
        task({ slug: 'one', position: 0 }),
        task({ slug: 'two', position: 1, step: 'implement', usd: 2 }),
        task({ slug: 'four', position: 3 }),
      ],
    });

    expect(applyItems(before.view, items)).toEqual(reloaded);
    expect(applyItems(applyItems(before.view, items), items)).toEqual(reloaded);
  });

  it("keeps only the shown milestone's rows, drops a row moved out and moves the task count", () => {
    const view = backlogView({ shown: 3, tasks: [task({ slug: 'one' }), task({ slug: 'two' })] });
    const items = itemsPart({
      tasks: rowChanges(
        [
          task({ slug: 'one', milestone: 4 }),
          task({ slug: 'five', milestone: 4 }),
          task({ slug: 'six', milestone: 3 }),
        ],
        bySlug,
        { order: ['one', 'two', 'five', 'six'] },
      ),
    });

    const applied = applyItems(view, items);

    expect(applied.tasks.map((row) => row.slug)).toEqual(['two', 'six']);
    expect(applied.taskCount).toBe(4);
    expect(applyItems({ ...view, shown: 'items' }, items).tasks).toEqual([]);
    expect(applyItems({ ...view, shown: null }, items).tasks).toEqual([]);
  });

  it('gives the reloaded view for a changed milestone, the requirements, the backlog fields and a decision', () => {
    const items = itemsPart({
      own: { repositories: ['shop', 'api'], readOnly: [], mergeMode: 'ok', paused: true },
      tasks: rowChanges([], bySlug, { order: ['one', 'two', 'three'] }),
      milestones: rowChanges([milestone({ number: 4, title: 'Shipping', status: 'active', etaMs: 5 })], byNumber, {
        order: ['3', '4'],
      }),
      requirements: [],
      lastDecisionId: 2,
      decisions: [{ id: 2, text: 'Cards only', who: 'ada', saidBy: 'planner', at: '2026-01-02T10:00:00.000Z' }],
    });

    const reloaded = backlogView({
      ...before.view,
      repositories: ['shop', 'api'],
      mergeMode: 'ok',
      paused: true,
      milestones: [milestone(), milestone({ number: 4, title: 'Shipping', status: 'active', etaMs: 5 })],
      requirements: [],
      lastDecisionId: 2,
    });

    expect(applyItems(before.view, items)).toEqual(reloaded);
    expect(applyItems(applyItems(before.view, items), items)).toEqual(reloaded);
  });
});

describe('appendDecisions', () => {
  const first = { id: 4, text: 'One', who: 'ada', saidBy: 'planner' as const, at: '2026-01-01T10:00:00.000Z' };
  const second = { id: 7, text: 'Two', who: 'ada', saidBy: 'person' as const, at: '2026-01-02T10:00:00.000Z' };
  const third = { id: 9, text: 'Three', who: 'ada', saidBy: 'planner' as const, at: '2026-01-03T10:00:00.000Z' };

  it('an event applied twice adds its decisions once', () => {
    const items = itemsPart({ decisions: [second], lastDecisionId: 7 });

    const once = appendDecisions([first], items);

    expect(once).toEqual([first, second]);
    expect(appendDecisions(once, items)).toEqual([first, second]);
  });

  it('adds nothing of a decision the list was read with after it was written, and adds the newer ones', () => {
    const items = itemsPart({ decisions: [first, second], lastDecisionId: 7 });

    expect(appendDecisions([first, second], items)).toEqual([first, second]);
    expect(appendDecisions([first], items)).toEqual([first, second]);
    expect(appendDecisions([], items)).toEqual([first, second]);
  });

  it('keeps the held decisions for a part that carries none', () => {
    expect(appendDecisions([first], itemsPart())).toEqual([first]);
  });

  it('drops an ended line, also when the event is applied twice and when it adds nothing', () => {
    const ends = itemsPart({ endedDecisions: [second.id] });

    const once = appendDecisions([first, second], ends);

    expect(once).toEqual([first]);
    expect(appendDecisions(once, ends)).toEqual([first]);
  });

  it('drops an ended line and adds the new one of the same part, once each time it is applied', () => {
    const items = itemsPart({ endedDecisions: [second.id], decisions: [third], lastDecisionId: 9 });

    const once = appendDecisions([first, second], items);

    expect(once).toEqual([first, third]);
    expect(appendDecisions(once, items)).toEqual([first, third]);
  });
});

describe('applyChat', () => {
  it('puts the events of a part in the chat newest first, once each, and the names of the tasks the chat names', () => {
    const added = {
      kind: 'action' as const,
      facts: { action: 'unpause', task: 'four' },
      at: '2026-01-02T10:00:00.000Z',
    };
    const items = itemsPart({
      events: [added],
      tasks: rowChanges(
        [task({ slug: 'one', title: 'Renamed' }), task({ slug: 'four', title: 'Four' }), task({ slug: 'five' })],
        bySlug,
        { removed: ['gone'], order: ['one', 'four', 'five'] },
      ),
    });
    const held = { ...before.chat, tasks: [taskName({ slug: 'gone' }), taskName({ slug: 'one' })] };
    const named = {
      ...held,
      events: [
        { kind: 'action' as const, facts: { action: 'skip', tasks: 'one, gone' }, at: '2026-01-01T10:00:00.000Z' },
      ],
    };

    const once = applyChat(named, { items });

    expect(once.events).toEqual([added, ...named.events]);
    expect(once.tasks).toEqual([
      taskName({ slug: 'one', title: 'Renamed' }),
      taskName({ slug: 'four', title: 'Four' }),
    ]);
    expect(applyChat(once, { items })).toEqual(once);
  });

  it('keeps at most the events a chat shows, newest first', () => {
    const many = Array.from({ length: 60 }, (_, index) => ({
      kind: 'action' as const,
      facts: { action: `step ${index}` },
      at: '2026-01-02T10:00:00.000Z',
    }));

    const items = itemsPart({ events: many, tasks: rowChanges([], bySlug, { order: ['one', 'two', 'three'] }) });

    expect(applyChat(before.chat, { items }).events).toHaveLength(50);
  });

  it('lays the names a live message carries over the chat, so the task it offers shows with no other read', () => {
    const offer = chatMessage({ id: 2, author: 'planner', text: 'Run it?', offers: [{ task: 'pay' }] });
    const pay = taskName({ slug: 'pay', title: 'Pay' });

    const once = applyChat(before.chat, { message: offer, names: [pay] });

    expect(once.tasks).toEqual([pay]);
    expect(applyChat(once, { message: offer, names: [pay] })).toEqual(once);
    expect(applyChat(once, { message: offer }).tasks).toEqual(once.tasks);
  });

  it('keeps a message once by its id, and the last turn', () => {
    const turn = { status: 'done' as const, reason: '', nextTryAt: null };
    const answer = chatMessage({ id: 2, author: 'planner', text: 'Done' });
    const entry = { message: answer, turn };

    const once = applyChat(before.chat, entry);

    expect(once.messages.map((message) => message.id)).toEqual([1, 2]);
    expect(once.lastTurn).toEqual(turn);
    expect(applyChat(once, entry)).toEqual(once);
    expect(applyChat(once, { message: { ...answer, state: 'read' } }).messages.at(-1)).toMatchObject({
      id: 2,
      state: 'read',
    });
  });
});

/** The summaries an event carries: these changed, and the list holds these names in this order. */
const summariesOf = (changed: BacklogSummary[], order: string[]) => ({ changed, removed: [], order });

describe('applyToList', () => {
  const list = [summaryOf(backlogView()), summaryOf(backlogView({ name: 'shop' }))];

  it("replaces the backlog's entry by its summary, keeping the list order and the newest message time", () => {
    const summary = { ...list[0], paused: true, lastMessageAt: null };
    const held = [{ ...list[0], lastMessageAt: '2026-01-02T10:00:00.000Z' }, list[1]];
    const entry = { backlog: 'swarmloop', summaries: summariesOf([summary], ['swarmloop', 'shop']) };

    const next = applyToList(held, entry);

    expect(next).toEqual([{ ...summary, lastMessageAt: '2026-01-02T10:00:00.000Z' }, list[1]]);
    expect(applyToList(next, entry)).toEqual(next);
  });

  it('sets the message time of an event that carries a message and no summary, and adds a new backlog last', () => {
    const message = chatMessage({ createdAt: '2026-02-01T10:00:00.000Z' });

    expect(applyToList(list, { backlog: 'shop', message })[1].lastMessageAt).toBe('2026-02-01T10:00:00.000Z');
    const added = {
      backlog: 'lab',
      summaries: summariesOf([summaryOf(backlogView({ name: 'lab' }))], ['swarmloop', 'shop', 'lab']),
    };
    expect(applyToList(list, added).map((one) => one.name)).toEqual(['swarmloop', 'shop', 'lab']);
    expect(applyToList(list, { backlog: 'lab', message })).toEqual(list);
  });
});
