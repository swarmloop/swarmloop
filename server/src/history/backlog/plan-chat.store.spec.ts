import { DataSource } from 'typeorm';
import type { PlanChatEntry } from '../../contract/backlog/plan-chat';
import { CommandEntity } from '../entities';
import { FigureReads } from '../kept-figures/figure-reads';
import { PlanChatStore, pendingMessages } from './plan-chat.store';
import { repositoryDatabase } from '../repository.spec-helpers';
import { RunRepository } from '../runs/run.repository';

const entry = (key: string, at: string): PlanChatEntry => ({
  key,
  role: 'person',
  author: 'ana',
  text: `text of ${key}`,
  at,
  state: 'pending',
});

describe('PlanChatStore', () => {
  it('keeps entries and revisions in the order they were appended', async () => {
    const db = await repositoryDatabase();
    try {
      await db.app.get(RunRepository).openWaiting('run-1', '/target');
      const store = db.app.get(PlanChatStore);
      await store.appendEntry('run-1', entry('message-a', '2026-01-01T00:00:00.000Z'));
      await store.appendRevision('run-1', {
        version: 2,
        reason: 'a message',
        summary: 'added one item',
        added: ['one'],
        changed: [],
        dropped: [],
        at: '2026-01-01T00:00:01.000Z',
      });
      await store.appendEntry('run-1', entry('message-b', '2026-01-01T00:00:02.000Z'));
      const log = await store.read('run-1');
      expect(log.entries.map((item) => item.key)).toEqual(['message-a', 'message-b']);
      expect(log.revisions.map((item) => item.version)).toEqual([2]);
    } finally {
      await db.close();
    }
  });

  it('writes an entry with a known key once', async () => {
    const db = await repositoryDatabase();
    try {
      await db.app.get(RunRepository).openWaiting('run-1', '/target');
      const store = db.app.get(PlanChatStore);
      await store.appendEntry('run-1', entry('message-a', '2026-01-01T00:00:00.000Z'));
      await store.appendEntry('run-1', entry('message-a', '2026-01-01T00:00:00.000Z'));
      expect((await store.read('run-1')).entries).toHaveLength(1);
    } finally {
      await db.close();
    }
  });

  it('keeps a person entry that is not an answer as one person message, once per key', async () => {
    const db = await repositoryDatabase();
    try {
      await db.app.get(RunRepository).openWaiting('run-1', '/target');
      const store = db.app.get(PlanChatStore);
      const reads = db.app.get(FigureReads);
      const kept = async () => ({
        quarters: (await reads.quarters({ from: '2026-01-01', to: '2026-01-01', tzOffset: 0, unit: 'day' })).map(
          ({ personMessages }) => personMessages,
        ),
        all: (await reads.totals(['all'])).map(({ personMessages }) => personMessages),
      });

      await store.appendEntry('run-1', entry('message-a', '2026-01-01T00:00:00.000Z'));
      await store.appendEntry('run-1', entry('message-a', '2026-01-01T00:00:00.000Z'));
      await store.appendEntry('run-1', { ...entry('reply-1', '2026-01-01T00:00:01.000Z'), role: 'planner' });
      await store.appendEntry('run-1', { ...entry('q-1', '2026-01-01T00:00:02.000Z'), kind: 'question' });
      await store.markTaken('run-1', ['message-a']);

      expect(await kept()).toEqual({ quarters: [1], all: [1] });
    } finally {
      await db.close();
    }
  });

  it('keeps no person message for the entry of a person answer, which counted when its command was accepted', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).openWaiting('run-1', '/target');
      await db.app.get(DataSource).getRepository(CommandEntity).insert({
        id: 'cmd-1',
        runId: run.id,
        type: 'answer',
        payload: '{}',
        actor: 'ana',
        state: 'accepted',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      });

      await db.app.get(PlanChatStore).appendEntry('run-1', entry('message-cmd-1', '2026-01-01T00:00:00.000Z'));

      expect(await db.app.get(FigureReads).totals(['all'])).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('keeps every entry of writes that start together, in the order they started', async () => {
    const db = await repositoryDatabase();
    try {
      await db.app.get(RunRepository).openWaiting('run-1', '/target');
      const store = db.app.get(PlanChatStore);
      const keys = ['a', 'b', 'c', 'd', 'e'].map((name) => `message-${name}`);
      db.clock.advance(1000);
      await Promise.all(keys.map((key) => store.appendEntry('run-1', entry(key, db.clock.iso()))));
      expect((await store.read('run-1')).entries.map((item) => item.key)).toEqual(keys);
    } finally {
      await db.close();
    }
  });

  it('refuses a run that is missing and still writes the next one', async () => {
    const db = await repositoryDatabase();
    try {
      await db.app.get(RunRepository).openWaiting('run-1', '/target');
      const store = db.app.get(PlanChatStore);
      await expect(store.appendEntry('gone', entry('message-a', '2026-01-01T00:00:00.000Z'))).rejects.toThrow(
        'gone is missing',
      );
      await store.appendEntry('run-1', entry('message-b', '2026-01-01T00:00:00.000Z'));
      expect((await store.read('run-1')).entries).toHaveLength(1);
      expect((await store.read('gone')).entries).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('lists pending person messages in order of time, and marks them taken once', async () => {
    const db = await repositoryDatabase();
    try {
      await db.app.get(RunRepository).openWaiting('run-1', '/target');
      const store = db.app.get(PlanChatStore);
      await store.appendEntry('run-1', entry('message-late', '2026-01-01T00:00:05.000Z'));
      await store.appendEntry('run-1', entry('message-early', '2026-01-01T00:00:01.000Z'));
      await store.appendEntry('run-1', { ...entry('reply-1', '2026-01-01T00:00:02.000Z'), role: 'planner' });
      expect((await store.pending('run-1')).map((item) => item.key)).toEqual(['message-early', 'message-late']);
      await store.markTaken('run-1', ['message-early', 'unknown']);
      expect((await store.pending('run-1')).map((item) => item.key)).toEqual(['message-late']);
      const once = await store.read('run-1');
      await store.markTaken('run-1', ['message-early']);
      expect(await store.read('run-1')).toEqual(once);
      expect(once.entries.find((item) => item.key === 'message-early')?.state).toBe('taken');
    } finally {
      await db.close();
    }
  });

  it('reads the chats of many runs as read does, and the empty chat for a run with none', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      const [first, second, none] = [
        await runs.openWaiting('run-1', '/target'),
        await runs.openWaiting('run-2', '/target'),
        await runs.openWaiting('run-3', '/target'),
      ];
      const store = db.app.get(PlanChatStore);
      await store.appendEntry('run-1', entry('message-a', '2026-01-01T00:00:02.000Z'));
      await store.appendEntry('run-1', entry('message-b', '2026-01-01T00:00:01.000Z'));
      await store.appendEntry('run-2', entry('message-c', '2026-01-01T00:00:03.000Z'));

      const chats = await store.readMany([first, second, none]);

      expect([...chats.keys()]).toEqual(['run-1', 'run-2', 'run-3']);
      expect(chats.get('run-1')).toEqual(await store.read('run-1'));
      expect(chats.get('run-2')).toEqual(await store.read('run-2'));
      expect(chats.get('run-3')).toEqual({ entries: [], revisions: [] });
      expect(pendingMessages(chats.get('run-1') ?? { entries: [] }).map((item) => item.key)).toEqual([
        'message-b',
        'message-a',
      ]);
      expect((await store.pending('run-1')).map((item) => item.key)).toEqual(['message-b', 'message-a']);
      expect(await store.readMany([])).toEqual(new Map());
    } finally {
      await db.close();
    }
  });

  it('marks pending entries taken with the reason they were closed for, and leaves taken ones alone', async () => {
    const db = await repositoryDatabase();
    try {
      await db.app.get(RunRepository).openWaiting('run-1', '/target');
      const store = db.app.get(PlanChatStore);
      await store.appendEntry('run-1', entry('message-a', '2026-01-01T00:00:01.000Z'));
      await store.appendEntry('run-1', entry('message-b', '2026-01-01T00:00:02.000Z'));
      await store.markTaken('run-1', ['message-a']);

      await store.markTaken('run-1', ['message-a', 'message-b'], 'skipped');

      const { entries } = await store.read('run-1');
      expect(entries.map((item) => [item.state, item.closed])).toEqual([
        ['taken', undefined],
        ['taken', 'skipped'],
      ]);
    } finally {
      await db.close();
    }
  });

  it('keeps a step question and its answer apart from the person messages, and gives an answer once', async () => {
    const db = await repositoryDatabase();
    try {
      await db.app.get(RunRepository).openWaiting('run-1', '/target');
      const store = db.app.get(PlanChatStore);
      const asked = (key: string, at: string): PlanChatEntry => ({
        ...entry(key, at),
        role: 'planner',
        kind: 'question',
        from: 'implement',
      });
      await store.appendEntry('run-1', entry('message-a', '2026-01-01T00:00:01.000Z'));
      await store.appendEntry('run-1', asked('ask-implement-2', '2026-01-01T00:00:03.000Z'));
      await store.appendEntry('run-1', asked('ask-implement-1', '2026-01-01T00:00:02.000Z'));
      await store.appendEntry('run-1', asked('ask-implement-1', '2026-01-01T00:00:09.000Z'));
      expect((await store.pending('run-1')).map((item) => item.key)).toEqual(['message-a']);
      expect((await store.pendingQuestions('run-1')).map((item) => item.key)).toEqual([
        'ask-implement-1',
        'ask-implement-2',
      ]);
      expect(await store.answersFor('run-1', 'implement')).toEqual([]);
      await store.appendEntry('run-1', {
        ...entry('escalate-ask-implement-1', '2026-01-01T00:00:05.000Z'),
        role: 'planner',
        kind: 'escalation',
        from: 'implement',
      });
      expect((await store.pendingEscalations('run-1')).map((item) => item.key)).toEqual(['escalate-ask-implement-1']);
      await store.markTaken('run-1', ['escalate-ask-implement-1']);
      expect(await store.pendingEscalations('run-1')).toEqual([]);
      await store.appendEntry('run-1', {
        ...entry('answer-1', '2026-01-01T00:00:04.000Z'),
        role: 'planner',
        kind: 'answer',
        from: 'implement',
      });
      expect((await store.answersFor('run-1', 'implement')).map((item) => item.key)).toEqual(['answer-1']);
      expect(await store.answersFor('run-1', 'code-review-quality')).toEqual([]);
      await store.markTaken('run-1', ['answer-1']);
      expect(await store.answersFor('run-1', 'implement')).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('lists the pending answers of a step oldest first, without another step, and drops one once taken', async () => {
    const db = await repositoryDatabase();
    try {
      await db.app.get(RunRepository).openWaiting('run-1', '/target');
      const store = db.app.get(PlanChatStore);
      const answer = (key: string, at: string, from: string): PlanChatEntry => ({
        ...entry(key, at),
        role: 'planner',
        kind: 'answer',
        from,
      });
      await store.appendEntry('run-1', answer('answer-2', '2026-01-01T00:00:03.000Z', 'implement'));
      await store.appendEntry('run-1', answer('answer-1', '2026-01-01T00:00:02.000Z', 'implement'));
      await store.appendEntry('run-1', answer('answer-review', '2026-01-01T00:00:01.000Z', 'code-review'));
      expect((await store.answersFor('run-1', 'implement')).map((item) => item.key)).toEqual(['answer-1', 'answer-2']);
      await store.markTaken('run-1', ['answer-1']);
      expect((await store.answersFor('run-1', 'implement')).map((item) => item.key)).toEqual(['answer-2']);
    } finally {
      await db.close();
    }
  });

  it('marks only the waiting answers given before the latest plan revision', async () => {
    const db = await repositoryDatabase();
    try {
      await db.app.get(RunRepository).openWaiting('run-1', '/target');
      const store = db.app.get(PlanChatStore);
      const answer = (key: string, at: string): PlanChatEntry => ({
        ...entry(key, at),
        role: 'planner',
        kind: 'answer',
        from: 'implement',
      });
      const marks = async () =>
        (await store.answersFor('run-1', 'implement')).map(({ key, beforeRevision }) => [key, beforeRevision === true]);
      const revision = (version: number, at: string) => ({
        version,
        reason: 'a message',
        summary: 'changed one item',
        added: [],
        changed: ['one'],
        dropped: [],
        at,
      });
      await store.appendEntry('run-1', answer('answer-1', '2026-01-01T00:00:01.000Z'));
      await store.appendEntry('run-1', answer('answer-3', '2026-01-01T00:00:03.000Z'));
      await store.appendEntry('run-1', answer('answer-2', '2026-01-01T00:00:05.000Z'));
      expect(await marks()).toEqual([
        ['answer-1', false],
        ['answer-3', false],
        ['answer-2', false],
      ]);

      await store.appendRevision('run-1', revision(2, '2026-01-01T00:00:03.000Z'));
      await store.appendRevision('run-1', revision(3, '2026-01-01T00:00:00.500Z'));
      expect(await marks()).toEqual([
        ['answer-1', true],
        ['answer-3', false],
        ['answer-2', false],
      ]);
    } finally {
      await db.close();
    }
  });

  it('stores a wait on pending entries, keeps since on a later one, clears it, and drops it when the entry is taken', async () => {
    const db = await repositoryDatabase();
    try {
      await db.app.get(RunRepository).openWaiting('run-1', '/target');
      const store = db.app.get(PlanChatStore);
      await store.appendEntry('run-1', entry('message-a', '2026-01-01T00:00:00.000Z'));
      await store.appendEntry('run-1', entry('message-b', '2026-01-01T00:00:01.000Z'));
      const wait = (since: string, retryAt: string) => ({
        on: 'model-host' as const,
        since,
        message: 'host down',
        retryAt,
      });
      await store.wait('run-1', ['message-a'], wait('2026-01-01T00:01:00.000Z', '2026-01-01T00:08:00.000Z'));
      await store.wait('run-1', ['message-a'], wait('2026-01-01T00:09:00.000Z', '2026-01-01T00:16:00.000Z'));
      let { entries } = await store.read('run-1');
      expect(entries[0].wait).toEqual(wait('2026-01-01T00:01:00.000Z', '2026-01-01T00:16:00.000Z'));
      expect(entries[1].wait).toBeUndefined();
      await store.wait('run-1', ['message-a'], null);
      expect((await store.read('run-1')).entries[0].wait).toBeUndefined();
      await store.wait('run-1', ['message-a'], wait('2026-01-01T00:01:00.000Z', '2026-01-01T00:08:00.000Z'));
      await store.markTaken('run-1', ['message-a']);
      ({ entries } = await store.read('run-1'));
      expect(entries[0]).toMatchObject({ state: 'taken' });
      expect(entries[0].wait).toBeUndefined();
    } finally {
      await db.close();
    }
  });
});
