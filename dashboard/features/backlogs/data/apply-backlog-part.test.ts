import { describe, expect, it } from 'vitest';
import type { LiveBacklog } from '@contract/backlog/chat';
import {
  backlogChatView,
  backlogView,
  chatMessage,
  itemsPart,
  milestone,
  summaryOf,
  task,
} from '../../../test/fixtures/backlog-fixtures';
import { applyToList, applyToPage } from './apply-backlog-part';

const before = {
  view: backlogView({
    milestones: [milestone(), milestone({ number: 4, title: 'Shipping', status: 'proposed' })],
    tasks: [
      task({ slug: 'one', position: 0 }),
      task({ slug: 'two', position: 1 }),
      task({ slug: 'three', position: 2 }),
    ],
    decisionCount: 1,
    events: [{ kind: 'action', facts: { action: 'pause' }, at: '2026-01-01T10:00:00.000Z' }],
  }),
  chat: backlogChatView(),
};

/** The page applying an event has to be the page a reload gives; `reloaded` is what the reload gives. */
function applied(entry: LiveBacklog) {
  return applyToPage(before, entry);
}

describe('applyToPage', () => {
  it('gives the reloaded view for a task row that changed, one that came and one that went', () => {
    const entry: LiveBacklog = {
      backlog: 'swarmloop',
      items: itemsPart({
        decisionCount: 1,
        tasks: [task({ slug: 'two', position: 1, step: 'implement', usd: 2 }), task({ slug: 'four', position: 3 })],
        removedTasks: ['three'],
      }),
    };

    const reloaded = backlogView({
      ...before.view,
      tasks: [
        task({ slug: 'one', position: 0 }),
        task({ slug: 'two', position: 1, step: 'implement', usd: 2 }),
        task({ slug: 'four', position: 3 }),
      ],
    });

    expect(applied(entry).view).toEqual(reloaded);
    expect(applyToPage(applied(entry), entry).view).toEqual(reloaded);
  });

  it('gives the reloaded view for a changed milestone, the requirements, the backlog fields, a decision and an event', () => {
    const entry: LiveBacklog = {
      backlog: 'swarmloop',
      items: itemsPart({
        own: { repositories: ['shop', 'api'], mergeMode: 'ok', paused: true },
        milestones: [milestone({ number: 4, title: 'Shipping', status: 'active', etaMs: 5 })],
        requirements: [],
        decisionCount: 2,
        decisions: [{ text: 'Cards only', who: 'ada', at: '2026-01-02T10:00:00.000Z' }],
        events: [{ kind: 'action', facts: { action: 'unpause' }, at: '2026-01-02T10:00:00.000Z' }],
      }),
    };

    const reloaded = backlogView({
      ...before.view,
      repositories: ['shop', 'api'],
      mergeMode: 'ok',
      paused: true,
      milestones: [milestone(), milestone({ number: 4, title: 'Shipping', status: 'active', etaMs: 5 })],
      requirements: [],
      decisionCount: 2,
      events: [{ kind: 'action', facts: { action: 'unpause' }, at: '2026-01-02T10:00:00.000Z' }, ...before.view.events],
    });

    expect(applied(entry).view).toEqual(reloaded);
    expect(applyToPage(applied(entry), entry).view).toEqual(reloaded);
  });

  it('keeps at most the events a page shows, newest first', () => {
    const many = Array.from({ length: 60 }, (_, index) => ({
      kind: 'action' as const,
      facts: { action: `step ${index}` },
      at: '2026-01-02T10:00:00.000Z',
    }));

    expect(applied({ backlog: 'swarmloop', items: itemsPart({ events: many }) }).view.events).toHaveLength(50);
  });

  it('keeps a message once by its id, and the last turn', () => {
    const turn = { status: 'done' as const, reason: '', nextTryAt: null };
    const answer = chatMessage({ id: 2, author: 'planner', text: 'Done' });
    const entry: LiveBacklog = { backlog: 'swarmloop', message: answer, turn };

    const once = applied(entry).chat;

    expect(once.messages.map((message) => message.id)).toEqual([1, 2]);
    expect(once.lastTurn).toEqual(turn);
    expect(applyToPage(applied(entry), entry).chat).toEqual(once);
    const read = applyToPage(applied(entry), { backlog: 'swarmloop', message: { ...answer, state: 'read' } }).chat;
    expect(read.messages.at(-1)).toMatchObject({ id: 2, state: 'read' });
  });
});

describe('applyToList', () => {
  const list = [summaryOf(backlogView()), summaryOf(backlogView({ name: 'shop' }))];

  it("replaces the backlog's entry by its summary, keeping the list order and the newest message time", () => {
    const summary = { ...list[0], paused: true, lastMessageAt: null };
    const held = [{ ...list[0], lastMessageAt: '2026-01-02T10:00:00.000Z' }, list[1]];

    const next = applyToList(held, { backlog: 'swarmloop', summary });

    expect(next).toEqual([{ ...summary, lastMessageAt: '2026-01-02T10:00:00.000Z' }, list[1]]);
    expect(applyToList(next, { backlog: 'swarmloop', summary })).toEqual(next);
  });

  it('sets the message time of an event that carries a message and no summary, and adds a new backlog last', () => {
    const message = chatMessage({ createdAt: '2026-02-01T10:00:00.000Z' });

    expect(applyToList(list, { backlog: 'shop', message })[1].lastMessageAt).toBe('2026-02-01T10:00:00.000Z');
    expect(
      applyToList(list, { backlog: 'lab', summary: summaryOf(backlogView({ name: 'lab' })) }).map((one) => one.name),
    ).toEqual(['swarmloop', 'shop', 'lab']);
    expect(applyToList(list, { backlog: 'lab', message })).toEqual(list);
  });
});
