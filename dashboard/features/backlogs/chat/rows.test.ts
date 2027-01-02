import { describe, expect, it } from 'vitest';
import { backlogChatView, backlogView, chatMessage, taskName } from '../../../test/fixtures/backlog-fixtures';
import { chatRows, liveOffers } from './rows';

describe('chatRows', () => {
  it('orders messages and by-hand actions by time, newest last, and leaves out the planner’s own actions', () => {
    const view = backlogView();
    const chat = backlogChatView({
      events: [
        { kind: 'action', facts: { action: 'pause', who: 'ada' }, at: '2026-01-01T10:05:00.000Z' },
        { kind: 'action', facts: { action: 'pause', who: 'ada', via: 'the planner' }, at: '2026-01-01T10:06:00.000Z' },
      ],
      messages: [
        chatMessage({ id: 2, author: 'planner', text: 'Done', createdAt: '2026-01-01T10:10:00.000Z' }),
        chatMessage({ id: 1, text: 'Hi', createdAt: '2026-01-01T10:00:00.000Z' }),
      ],
    });

    const rows = chatRows(chat, view, 'ada');

    expect(rows.map((row) => row.key)).toEqual(['message-1', 'action-0', 'message-2']);
    expect(rows[1]).toMatchObject({ type: 'info', sentence: 'ada paused the backlog.' });
  });

  it('puts each decision among the messages by its time, named by who said it, keyed by its id', () => {
    const view = backlogView();
    const decisions = [
      { id: 1, text: 'Use cards only', who: 'ada', saidBy: 'planner' as const, at: '2026-01-01T10:05:00.000Z' },
      { id: 2, text: 'Ship it', who: 'bob', saidBy: 'person' as const, at: '2026-01-01T10:06:00.000Z' },
    ];
    const chat = backlogChatView({
      messages: [
        chatMessage({ id: 1, text: 'Hi', createdAt: '2026-01-01T10:00:00.000Z' }),
        chatMessage({ id: 2, text: 'Ok', createdAt: '2026-01-01T10:10:00.000Z' }),
      ],
    });

    const rows = chatRows(chat, view, 'ada', decisions);

    expect(rows.map((row) => row.key)).toEqual(['message-1', 'decision-1', 'decision-2', 'message-2']);
    expect(rows[1]).toEqual({ type: 'decision', key: 'decision-1', sentence: 'planner decided: Use cards only' });
    expect(rows[2]).toEqual({ type: 'decision', key: 'decision-2', sentence: 'bob decided: Ship it' });
  });

  it('puts a decision older than every message first and one newer last, before the turn row', () => {
    const view = backlogView();
    const decisions = [
      { id: 2, text: 'Late', who: 'ada', saidBy: 'planner' as const, at: '2026-01-01T11:00:00.000Z' },
      { id: 1, text: 'Early', who: 'ada', saidBy: 'planner' as const, at: '2026-01-01T09:00:00.000Z' },
    ];
    const chat = backlogChatView({
      messages: [chatMessage({ id: 1, text: 'Hi', createdAt: '2026-01-01T10:00:00.000Z' })],
      lastTurn: { status: 'waiting', reason: 'Busy.', nextTryAt: null },
    });

    const rows = chatRows(chat, view, 'ada', decisions);

    expect(rows.map((row) => row.key)).toEqual(['decision-1', 'message-1', 'decision-2', 'turn']);
  });

  it('puts a line first that says how many older messages are left out', () => {
    const rows = chatRows(backlogChatView({ older: 3 }), backlogView(), 'ada');

    expect(rows[0]).toEqual({ type: 'older', key: 'older', sentence: '3 older messages are left out.' });
  });

  it('names task titles, never slugs, in an action', () => {
    const chat = backlogChatView({
      messages: [],
      events: [
        {
          kind: 'action',
          facts: { action: 'skip task', who: 'ada', task: 'pay-by-card' },
          at: '2026-01-01T10:05:00.000Z',
        },
      ],
      tasks: [taskName()],
    });

    const rows = chatRows(chat, backlogView({ tasks: [] }), 'ada');

    expect(rows).toEqual([{ type: 'info', key: 'action-0', sentence: 'ada skipped “Pay by card”.' }]);
    const gone = chatRows({ ...chat, tasks: [] }, backlogView({ tasks: [] }), 'ada');
    expect(gone).toEqual([{ type: 'info', key: 'action-0', sentence: 'ada skipped a task.' }]);
  });

  it('shows a stored message that offered or proposed a milestone as its text, and gives a person message no offers', () => {
    const old = { proposes: 5, offers: [{ milestone: 5 }] } as unknown as Parameters<typeof chatMessage>[0];
    const chat = backlogChatView({
      messages: [
        chatMessage({ id: 1, author: 'planner', text: 'Here is M5.', ...old }),
        chatMessage({ id: 2, author: 'person', offers: [{ task: 'pay-by-card' }] }),
      ],
    });

    const rows = chatRows(chat, backlogView(), 'ada');

    expect(rows.map((row) => (row.type === 'message' ? [row.message.text, row.offers] : null))).toEqual([
      ['Here is M5.', []],
      ['Plan the checkout', []],
    ]);
  });

  it('shows the last turn: failed with Resume for the owner only, running as the working row', () => {
    const failed = backlogChatView({
      messages: [],
      lastTurn: { status: 'failed', reason: 'It broke', nextTryAt: null },
    });
    const running = backlogChatView({
      messages: [],
      lastTurn: { status: 'running', reason: '', nextTryAt: null },
    });

    expect(chatRows(failed, backlogView(), 'ada')).toMatchObject([
      { type: 'problem', reason: 'It broke', resume: true },
    ]);
    expect(chatRows(failed, backlogView(), 'bob')).toMatchObject([{ type: 'problem', resume: false }]);
    expect(chatRows(running, backlogView(), 'ada')).toEqual([{ type: 'working', key: 'turn', startedAt: null }]);
  });

  it('shows what the start of a running turn waits for, and the working row once it does not', () => {
    const place = 'Waiting for a free agent place (4 of 4 busy)';
    const waiting = backlogChatView({ messages: [], lastTurn: { status: 'running', reason: place, nextTryAt: null } });
    expect(chatRows(waiting, backlogView(), 'ada')).toEqual([{ type: 'info', key: 'turn', sentence: place }]);
    expect(chatRows(waiting, backlogView(), 'ada').some((row) => row.type === 'working')).toBe(false);
    const started = backlogChatView({ messages: [], lastTurn: { status: 'running', reason: '', nextTryAt: null } });
    expect(chatRows(started, backlogView(), 'ada')).toEqual([{ type: 'working', key: 'turn', startedAt: null }]);
  });

  it('shows a waiting turn and an applied turn that waits for a host with their next try, not the working row', () => {
    const next = '2026-11-22T14:36:41.506Z';
    const reason = 'github.com did not answer';
    const info = [{ type: 'info', key: 'turn', sentence: expect.stringContaining('The planner tries again at') }];
    for (const status of ['waiting', 'applied'] as const) {
      const view = backlogChatView({ messages: [], lastTurn: { status, reason, nextTryAt: next } });
      expect(chatRows(view, backlogView(), 'ada')).toEqual(info);
    }
    const applied = backlogChatView({ messages: [], lastTurn: { status: 'applied', reason: '', nextTryAt: null } });
    expect(chatRows(applied, backlogView(), 'ada')).toEqual([{ type: 'working', key: 'turn', startedAt: null }]);
  });

  it('ends the rows with the working row of a running turn, with the time it started', () => {
    const startedAt = '2026-01-01T10:00:00.000Z';
    const chat = backlogChatView({
      messages: [chatMessage({ id: 1, text: 'Hi', createdAt: '2026-01-01T09:00:00.000Z' })],
      lastTurn: { status: 'running', reason: '', nextTryAt: null, startedAt },
    });

    expect(chatRows(chat, backlogView(), 'ada').map((row) => row.type)).toEqual(['message', 'working']);
    expect(chatRows(chat, backlogView(), 'ada').at(-1)).toEqual({ type: 'working', key: 'turn', startedAt });
  });
});

describe('liveOffers', () => {
  const planner = (overrides: Parameters<typeof chatMessage>[0]) => chatMessage({ author: 'planner', ...overrides });

  it('gives no offer for an old stored offer of a milestone', () => {
    const old = { offers: [{ milestone: 4 }] } as unknown as Parameters<typeof chatMessage>[0];

    expect(liveOffers(planner(old), [])).toEqual([]);
  });

  it('keeps an offered task only while it has not started, and is not settled, whatever its milestone', () => {
    // The names come from the chat, not from the tasks the page shows: the view holds none of them.
    const names = [
      taskName({ slug: 'idle', title: 'Idle one', status: 'waiting', milestone: null }),
      taskName({ slug: 'going', status: 'running', runKey: 'going-1', milestone: null }),
      taskName({ slug: 'dropped', status: 'skipped', milestone: null }),
      taskName({ slug: 'done', status: 'merged', milestone: null }),
      taskName({ slug: 'inside', status: 'waiting', milestone: 3 }),
    ];
    const offers = ['idle', 'going', 'dropped', 'done', 'inside', 'missing'].map((slug) => ({ task: slug }));

    expect(liveOffers(planner({ offers }), names)).toEqual([
      { slug: 'idle', title: 'Idle one' },
      { slug: 'inside', title: 'Pay by card' },
    ]);
  });
});
