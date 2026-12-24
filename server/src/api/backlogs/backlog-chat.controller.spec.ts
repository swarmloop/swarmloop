import 'reflect-metadata';
import { checkInput } from '../../core/input/check-input';
import { ConflictException, ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { BadRequestException } from '@nestjs/common';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig } from '../../config/env/env';
import { testEnv } from '../../config/env/env.spec-helpers';
import type { AttachmentRef } from '../../contract/documents/attachments';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { AttachmentStore } from '../../history/files/attachment-store';
import { backlogMessageKey } from '../../history/backlog/message-key';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import type { BacklogChatRepository } from '../../history/backlog/chat.repository';
import type { BacklogMessageRecord, BacklogTurnRecord } from '../../history/backlog/writers';
import type { BacklogRepository } from '../../history/backlog/backlog.repository';
import type { BacklogEventRecord } from '../../history/backlog/writers';
import type { BacklogQueries } from '../../pipeline/backlog/queries';
import { BacklogActionSupport } from '../../pipeline/backlog/actions/action-support';
import { NoFailedTurn, type BacklogPlanner } from '../../pipeline/backlog/planner/backlog-planner';
import { BacklogChatController, postBody } from './backlog-chat.controller';
import { BacklogChatService } from './backlog-chat.service';
import type { Clock } from '../../core/clock';
import type { LiveBacklog } from '../../contract/backlog/chat';
import type { ChatNamed } from '../../contract/backlog/chat-names';
import type { LiveHub } from '../../live/live.hub';

function setup(resumeError?: Error) {
  const messages: BacklogMessageRecord[] = [];
  const turns: BacklogTurnRecord[] = [];
  const woken: number[] = [];
  const resumed: string[] = [];
  const shown: LiveBacklog[] = [];
  const live = { backlog: (entry: LiveBacklog) => shown.push(entry) };
  const events: BacklogEventRecord[] = [];
  const named: ChatNamed[] = [];
  const backlogs = {
    findBacklog: async (name: string) => (name === 'shop' ? { id: 7, name, owner: 'ada' } : null),
    events: async () => events,
  };
  const queries = {
    chatNames: async (_id: number, names: ChatNamed) => {
      named.push(names);
      return [{ slug: 'pay', title: 'Pay', milestone: 2, status: 'waiting', runKey: null }];
    },
  };
  const chats = {
    addPersonMessage: async (backlogId: number, text: string, key: string, attachments: AttachmentRef[]) => {
      if (messages.some((message) => message.messageKey === key)) return null;
      messages.push({
        id: messages.length + 1,
        backlogId,
        messageKey: key,
        author: 'person',
        kind: 'message',
        text,
        proposes: null,
        turn: null,
        attachments,
        offers: [],
        createdAt: 'now',
      });
      return messages[messages.length - 1];
    },
    lastMessages: async () => ({ messages, older: 3 }),
    lastTurnOf: async (backlogId: number) => turns.filter((turn) => turn.backlogId === backlogId).at(-1) ?? null,
  };
  const planner = {
    wake: (id: number) => woken.push(id),
    resume: async (name: string) => {
      resumed.push(name);
      if (resumeError) throw resumeError;
    },
  };
  const files = new AttachmentStore(
    new AppConfig(testEnv({ SWARMLOOP_ROOT: mkdtempSync(join(tmpdir(), 'backlog-chat-')) })),
    new FakeClock(),
  );
  const support = new BacklogActionSupport(backlogs as unknown as BacklogRepository, {} as Clock);
  const service = new BacklogChatService(
    support,
    chats as unknown as BacklogChatRepository,
    planner as unknown as BacklogPlanner,
    files,
    backlogs as unknown as BacklogRepository,
    queries as unknown as BacklogQueries,
    live as unknown as LiveHub,
  );
  return { routes: new BacklogChatController(service), files, messages, turns, woken, resumed, shown, events, named };
}

describe('BacklogChatController', () => {
  it('refuses an anonymous caller and a person who is not the owner, and stores and wakes nothing', async () => {
    const { routes, messages, woken } = setup();
    await expect(routes.post(null, 'shop', { text: 'hi' })).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(routes.post('bob', 'shop', { text: 'hi' })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(routes.resume(null, 'shop')).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(routes.resume('bob', 'shop')).rejects.toBeInstanceOf(ForbiddenException);
    expect(messages).toEqual([]);
    expect(woken).toEqual([]);
  });

  it('stores the owner text trimmed once per request and wakes the planner once', async () => {
    const { routes, messages, woken, shown } = setup();
    const first = await routes.post('ada', 'shop', { text: '  plan it  ' }, 'req-1');
    await routes.post('ada', 'shop', { text: '  plan it  ' }, 'req-1');
    expect(shown.map((entry) => [entry.backlog, entry.message?.author, entry.message?.text])).toEqual([
      ['shop', 'person', 'plan it'],
    ]);
    expect(messages.map((message) => [message.messageKey, message.text])).toEqual([['message-req-1', 'plan it']]);
    expect(woken).toEqual([7]);
    expect(first.messages).toHaveLength(1);
  });

  it('keeps the files with the message, once per request, and shows them in the view', async () => {
    const { routes, files, messages, shown: pushed } = setup();
    const file = await files.stage('shot.png', Buffer.from('png'));
    const first = await routes.post('ada', 'shop', { text: 'see', attachments: [file.id] }, 'req-2');
    const again = await routes.post('ada', 'shop', { text: 'see', attachments: [file.id] }, 'req-2');
    expect(messages).toHaveLength(1);
    expect(messages[0].attachments).toEqual([file]);
    const shown = [{ ...file, path: `/files/${backlogMessageKey(7)}/attachments/shot.png` }];
    expect(pushed[0]?.message?.attachments).toEqual(shown);
    expect(first.messages[0].attachments).toEqual(shown);
    expect(again.messages[0].attachments).toEqual(shown);
    await routes.post('ada', 'shop', { text: 'plain' });
    expect((await routes.messages('shop')).messages[1]).not.toHaveProperty('attachments');
  });

  it('refuses an unknown upload id and stores nothing', async () => {
    const { routes, messages, woken } = setup();
    await expect(routes.post('ada', 'shop', { text: 'see', attachments: ['0'.repeat(32)] })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(messages).toEqual([]);
    expect(woken).toEqual([]);
  });

  it('stores two messages that come without a key', async () => {
    const { routes, messages } = setup();
    await routes.post('ada', 'shop', { text: 'one' });
    await routes.post('ada', 'shop', { text: 'one' });
    expect(messages).toHaveLength(2);
  });

  it('refuses an empty text and an unknown backlog', async () => {
    const { routes } = setup();
    await expect(routes.post('ada', 'shop', { text: '   ' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(routes.post('ada', 'nope', { text: 'hi' })).rejects.toBeInstanceOf(NotFoundException);
    await expect(routes.messages('nope')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('shows the messages with what they propose, how many are older, and the last turn with its use', async () => {
    const { routes, messages, turns } = setup();
    messages.push({
      id: 1,
      backlogId: 7,
      messageKey: 'k',
      author: 'planner',
      kind: 'message',
      text: 'Run it?',
      proposes: 2,
      turn: 't1',
      attachments: [],
      offers: [],
      createdAt: 'now',
    });
    turns.push(
      { backlogId: 7, turnKey: 't0', status: 'failed', reason: 'older', nextTryAt: null, createdAt: 'earlier' },
      {
        backlogId: 7,
        turnKey: 't1',
        status: 'done',
        reason: '',
        nextTryAt: null,
        createdAt: 'then',
        runtime: 'claude',
        model: 'opus',
        effort: 'high',
        tokensIn: 10,
        tokensOut: 20,
        usd: 0.5,
        durationMs: 1500,
      },
      { backlogId: 8, turnKey: 'other', status: 'done', reason: '', nextTryAt: null, createdAt: 'then' },
    );
    const chat = await routes.messages('shop');
    expect(chat.older).toBe(3);
    expect(chat.messages).toEqual([
      { id: 1, author: 'planner', kind: 'message', text: 'Run it?', proposes: 2, offers: [], createdAt: 'now' },
    ]);
    expect(chat.lastTurn).toEqual({
      status: 'done',
      reason: '',
      nextTryAt: null,
      runtime: 'claude',
      model: 'opus',
      effort: 'high',
      tokensIn: 10,
      tokensOut: 20,
      usd: 0.5,
      durationMs: 1500,
      startedAt: 'then',
    });
  });

  it('carries the events and the names of the tasks they and the messages name', async () => {
    const { routes, messages, events, named } = setup();
    events.push(
      {
        id: 1,
        turn: null,
        backlogId: 7,
        eventKey: 'a',
        kind: 'action',
        facts: { action: 'add tasks', tasks: 'pay, ship' },
        createdAt: 'e1',
      },
      {
        id: 2,
        turn: null,
        backlogId: 7,
        eventKey: 'b',
        kind: 'action',
        facts: { action: 'skip task', task: 'old' },
        createdAt: 'e2',
      },
    );
    messages.push({
      id: 1,
      backlogId: 7,
      messageKey: 'k',
      author: 'planner',
      kind: 'message',
      text: 'Run it?',
      proposes: 2,
      turn: null,
      attachments: [],
      offers: [{ task: 'pay' }, { milestone: 3 }],
      createdAt: 'now',
    });

    const chat = await routes.messages('shop');

    expect(chat.events).toEqual([
      { kind: 'action', facts: { action: 'add tasks', tasks: 'pay, ship' }, at: 'e1' },
      { kind: 'action', facts: { action: 'skip task', task: 'old' }, at: 'e2' },
    ]);
    expect(chat.tasks).toEqual([{ slug: 'pay', title: 'Pay', milestone: 2, status: 'waiting', runKey: null }]);
    expect(named).toEqual([{ slugs: ['pay', 'ship', 'old', 'pay'], milestones: [3, 2] }]);
  });

  it('asks the planner to rerun the failed turn and answers the chat', async () => {
    const { routes, resumed } = setup();
    expect((await routes.resume('ada', 'shop')).messages).toEqual([]);
    expect(resumed).toEqual(['shop']);
  });

  it('answers 404 when the backlog has no failed turn', async () => {
    const { routes } = setup(new NoFailedTurn('shop has no failed turn to resume'));
    await expect(routes.resume('ada', 'shop')).rejects.toEqual(
      new NotFoundException('shop has no failed turn to resume'),
    );
  });

  it('answers 409 with the reason while the planner works on a turn', async () => {
    const { routes } = setup(new SwarmloopError('shop: the planner is working on a turn'));
    await expect(routes.resume('ada', 'shop')).rejects.toEqual(
      new ConflictException('shop: the planner is working on a turn'),
    );
  });
});

describe('the body of a backlog message', () => {
  it('accepts a text with attachment ids', () => {
    expect(checkInput(postBody, { text: 'hi', attachments: ['u1'] })).toEqual({ text: 'hi', attachments: ['u1'] });
  });

  it.each([
    [{}, '"text" is required'],
    [{ text: 4 }, '"text" must be a string'],
    [{ text: 'hi', attachments: 'u1' }, '"attachments" must be an array'],
    [{ text: 'hi', attachments: [1] }, '"attachments[0]" must be a string'],
    [{ text: 'hi', note: 'x' }, '"note" is not allowed'],
    [undefined, 'is required'],
  ])('refuses %j, naming the field', (body, message) => {
    expect(() => checkInput(postBody, body)).toThrow(message);
  });
});
