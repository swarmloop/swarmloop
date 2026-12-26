import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource, type Repository } from 'typeorm';
import { meterDatabase } from '../../api/database-meter.spec-helpers';
import type { StepName } from '../../contract/steps/steps';
import { LiveHub } from '../../live/live.hub';
import type { StepEvent } from '../../contract/steps/step-events';
import { measureStatements } from '../../testing/query-count.spec-helpers';
import { repositoryDatabase } from '../repository.spec-helpers';
import { RunEntity, StepEventEntity } from '../entities';
import { RunRepository } from '../runs/run.repository';
import { StepEventLog } from './step-event.log';
import { StepEventOutputEntity } from './step-event-output.entity';

function event(seq: number, overrides: Partial<StepEvent> = {}): StepEvent {
  return {
    payloadVersion: 1,
    eventId: `event-${seq}`,
    runId: 1,
    attemptId: 'attempt-1',
    step: 'commit',
    seq,
    occurredAt: '2026-01-01T00:00:00.000Z',
    parentSpanId: null,
    kind: 'attempt.finished',
    route: 'ok',
    summary: `summary ${seq}`,
    ...overrides,
  } as StepEvent;
}

describe('StepEventLog', () => {
  let database: Awaited<ReturnType<typeof repositoryDatabase>>;
  let log: StepEventLog;

  beforeEach(async () => {
    database = await repositoryDatabase();
    log = database.app.get(StepEventLog);
  });

  afterEach(() => database.close());

  it('stores an event and reads it back with its payload', async () => {
    await log.append([event(1)]);
    expect(await log.page(1, {})).toEqual({ events: [event(1)], next: null });
    expect(await log.lastSeq(1)).toBe(1);
    expect(await log.lastSeq(2)).toBe(0);
  });

  it('masks a token in any string of the payload and keeps the JSON valid', async () => {
    await log.append([
      event(1, {
        kind: 'command.started',
        spanId: 's',
        actor: 'server',
        repo: 'demo',
        cwd: '.',
        executable: 'git',
        args: ['push', 'https://user:ghp_abcDEF123456@host/x.git', 'Authorization: Bearer abc.def'],
      }),
    ]);
    const [stored] = (await log.page(1, {})).events;
    expect(stored).toMatchObject({ args: ['push', 'https://***@host/x.git', 'Authorization: ***'] });
  });

  it('pages after a seq, for one step, at most 500 at a time', async () => {
    const events = Array.from({ length: 600 }, (_, index) =>
      event(index + 1, { step: index % 2 === 0 ? 'commit' : 'branch' }),
    );
    await log.append(events.slice(0, 300));
    await log.append(events.slice(300));
    const first = await log.page(1, { limit: 1000 });
    expect(first.events).toHaveLength(500);
    expect(first.next).toBe(500);
    const second = await log.page(1, { after: first.next ?? 0, limit: 1000 });
    expect(second.events.map(({ seq }) => seq)).toEqual(Array.from({ length: 100 }, (_, index) => 501 + index));
    expect(second.next).toBeNull();
    expect((await log.page(1, { limit: 0 })).events).toHaveLength(1);
    const branch = await log.page(1, { step: 'branch', after: 10, limit: 3 });
    expect(branch.events.map(({ seq }) => seq)).toEqual([12, 14, 16]);
    expect(branch.next).toBe(16);
  });

  it('reads the newest end of a step, not an end of another step or an older attempt', async () => {
    await log.append([
      event(1, { step: 'pipeline', summary: 'old' }),
      event(2, { step: 'pipeline', kind: 'attempt.interrupted', summary: 'newest' }),
      event(3, { step: 'commit', summary: 'other step' }),
      event(4, { step: 'pipeline', kind: 'agent.launched' }),
    ]);
    expect(await log.lastEnd(1, 'pipeline')).toMatchObject({ seq: 2, summary: 'newest' });
    expect(await log.lastEnd(1, 'branch')).toBeNull();
    expect(await log.lastEnd(2, 'pipeline')).toBeNull();
  });

  it('keeps a second event of a run with the next seq', async () => {
    await log.append([event(1)]);
    await log.append([event(1)]);
    expect((await log.page(1, {})).events.map(({ seq }) => seq)).toEqual([1, 2]);
    await log.append([event(1, { runId: 2 })]);
    expect((await log.page(2, {})).events.map(({ seq }) => seq)).toEqual([1]);
  });

  it('keeps two appends of one run that go at once, numbered in the order they came', async () => {
    await Promise.all([
      log.append([event(1, { attemptId: 'attempt-1' })]),
      log.append([event(1, { attemptId: 'attempt-2' })]),
    ]);
    const { events } = await log.page(1, {});
    expect(events.map(({ seq, attemptId }) => [seq, attemptId])).toEqual([
      [1, 'attempt-1'],
      [2, 'attempt-2'],
    ]);
  });

  describe('tool outputs and agent reads', () => {
    type Where = { attemptId?: string; step?: StepName };
    const agent = (fields: object) => event(1, { step: 'implement', ...fields });
    const outputs = () =>
      database.app.get<Repository<StepEventOutputEntity>>(getRepositoryToken(StepEventOutputEntity));
    const tool = (overrides: Where = {}) =>
      agent({
        step: 'implement',
        kind: 'agent.tool',
        tool: 'Bash',
        target: 'ls',
        status: 'ok',
        durationMs: 1,
        resultLine: 'a',
        ...overrides,
      });
    const message = (text: string, overrides: Where = {}) =>
      agent({ kind: 'agent.message', text, chars: text.length, ...overrides });
    const block = (text: string, name: 'thinking' | 'result', overrides: Where = {}) =>
      agent({ kind: 'agent.block', block: name, type: 'x', text, ...overrides });

    it("replaces an attempt's agent events and their outputs, and keeps every other event", async () => {
      await log.append(
        [message('old'), tool(), message('other attempt', { attemptId: 'attempt-2' }), event(1, { step: 'implement' })],
        [{ index: 1, text: 'old output' }],
      );
      await log.replaceAgentEvents(
        1,
        'implement',
        'attempt-1',
        [message('new'), tool()],
        [{ index: 1, text: 'new output' }],
      );
      const raw = await log.rawPage(1, 'implement', 'attempt-1');
      expect(raw.events.map((item) => [item.event.kind, item.output])).toEqual([
        ['agent.message', null],
        ['agent.tool', 'new output'],
      ]);
      expect(await log.agentText(1, 'implement', 'attempt-1')).toEqual(['new']);
      expect(await log.agentText(1, 'implement', 'attempt-2')).toEqual(['other attempt']);
      expect((await log.page(1, {})).events.some((item) => item.kind === 'attempt.finished')).toBe(true);
      expect((await outputs().find()).map((row) => row.text)).toEqual(['new output']);
    });

    it('keeps the old events and outputs when the new ones cannot be stored', async () => {
      await log.append([message('old'), tool()], [{ index: 1, text: 'old output' }]);
      const cycle: Record<string, unknown> = {};
      cycle.self = cycle;
      await expect(
        log.replaceAgentEvents(1, 'implement', 'attempt-1', [
          message('new'),
          agent({ kind: 'agent.message', text: 'x', cycle }),
        ]),
      ).rejects.toThrow();
      expect(await log.agentText(1, 'implement', 'attempt-1')).toEqual(['old']);
      expect((await outputs().find()).map((row) => row.text)).toEqual(['old output']);
    });

    it('stores an output apart from its event, so a page reads none of it', async () => {
      await log.append([message('hi'), tool()], [{ index: 1, text: 'full output' }]);
      const stored = await outputs().find();
      expect(stored.map((row) => row.text)).toEqual(['full output']);
      const { events } = await log.page(1, {});
      expect(JSON.stringify(events)).not.toContain('full output');
      const raw = await log.rawPage(1, 'implement', 'attempt-1');
      expect(raw.events.map((entry) => entry.output)).toEqual([null, 'full output']);
    });

    it('masks a secret in an output', async () => {
      await log.append([tool()], [{ index: 0, text: 'Authorization: Bearer abc.def' }]);
      const raw = await log.rawPage(1, 'implement', 'attempt-1');
      expect(raw.events[0].output).toBe('Authorization: ***');
      const [row] = await outputs().find();
      expect(row.text).toBe('Authorization: ***');
    });

    it('stores the events of one append and their outputs in two statements, numbered after the events already stored', async () => {
      await database.app.get(RunRepository).openWaiting('run-1', '/target');
      await log.append([event(1)]);
      const drafts = [message('m1'), tool(), message('m2'), tool(), message('m3')];
      const { counted } = await measureStatements(database.app.get(DataSource), () =>
        log.append(drafts, [
          { index: 1, text: 'first output' },
          { index: 3, text: 'second output' },
        ]),
      );
      expect(counted.map((statement) => statement.text.trim().split(/\s/)[0])).toEqual(['INSERT', 'INSERT']);
      const { events } = await log.page(1, { after: 1 });
      expect(events).toEqual(drafts.map((draft, index) => ({ ...draft, seq: index + 2 })));
      const raw = await log.rawAfter(1, 'implement', 'attempt-1', 1);
      expect(raw.map((entry) => entry.output)).toEqual([null, 'first output', null, 'second output', null]);
    });

    it('stores an append with outputs and a plain save that run at the same time', async () => {
      const run = await database.app.get(RunRepository).openWaiting('run-1', '/target');
      const runs = database.app.get<Repository<RunEntity>>(getRepositoryToken(RunEntity));
      const drafts = Array.from({ length: 5 }, () => tool({ step: 'implement' }));
      const outputsOf = drafts.map((_, index) => ({ index, text: `out ${index}` }));
      await Promise.all([
        log.append(drafts, outputsOf),
        ...Array.from({ length: 5 }, (_, index) => runs.save({ ...run, id: run.id, key: `run-${index}` })),
      ]);
      expect((await outputs().find()).map((row) => row.text).sort()).toEqual(outputsOf.map((out) => out.text));
      expect(await log.lastSeq(1)).toBe(5);
      expect(await runs.findOneByOrFail({ id: run.id })).toBeDefined();
    });

    it('gives the newest page first and the earlier events below it, with no overlap', async () => {
      const drafts = Array.from({ length: 5 }, (_, index) => message(`m${index}`));
      await log.append([event(1, { step: 'plan' }), ...drafts]);
      const newest = await log.rawPage(1, 'implement', 'attempt-1', undefined, 2);
      expect(newest.events.map((entry) => entry.event.seq)).toEqual([5, 6]);
      expect(newest.before).toBe(5);
      const middle = await log.rawPage(1, 'implement', 'attempt-1', newest.before ?? 0, 2);
      expect(middle.events.map((entry) => entry.event.seq)).toEqual([3, 4]);
      const oldest = await log.rawPage(1, 'implement', 'attempt-1', middle.before ?? 0, 2);
      expect(oldest.events.map((entry) => entry.event.seq)).toEqual([2]);
      expect(oldest.before).toBeNull();
    });

    it('gives only the agent events after a seq, oldest first, with their outputs, redacted', async () => {
      await log.append(
        [message('m1'), tool(), event(1), tool(), message('other', { attemptId: 'attempt-2' })],
        [
          { index: 1, text: 'first output' },
          { index: 3, text: 'Authorization: Bearer abc.def' },
        ],
      );
      const after = await log.rawAfter(1, 'implement', 'attempt-1', 1);
      expect(after.map((entry) => [entry.event.seq, entry.output])).toEqual([
        [2, 'first output'],
        [4, 'Authorization: ***'],
      ]);
      expect(await log.rawAfter(1, 'implement', 'attempt-1', 4)).toEqual([]);
      expect((await log.rawAfter(1, 'implement', 'attempt-1', 0, 1)).map((entry) => entry.event.seq)).toEqual([1]);
    });

    it('leaves out another attempt, another step and events that are not the agent’s', async () => {
      await log.append([
        message('mine'),
        message('other attempt', { attemptId: 'attempt-2' }),
        message('other step', { step: 'plan' }),
        event(1, { step: 'implement' }),
      ]);
      const raw = await log.rawPage(1, 'implement', 'attempt-1');
      expect(raw.events.map((entry) => entry.event.seq)).toEqual([1]);
      expect(raw.before).toBeNull();
    });

    it('gives the messages of several attempts in order in one statement, and none for an attempt that said nothing', async () => {
      await log.append([
        message('first'),
        message('other', { attemptId: 'attempt-2' }),
        message('second'),
        block('', 'thinking', { attemptId: 'attempt-3' }),
        message('another step', { step: 'plan' }),
      ]);
      const meter = meterDatabase(database.app.get(DataSource));
      const read = await meter.measure(() => log.agentTextsOf(1, 'implement', ['attempt-1', 'attempt-2', 'attempt-3']));
      expect(read.sources).toHaveLength(1);
      expect([...read.result]).toEqual([
        ['attempt-1', ['first', 'second']],
        ['attempt-2', ['other']],
      ]);
      expect((await log.agentTextsOf(1, 'implement', [])).size).toBe(0);
    });

    it('gives the messages of an attempt in order, and a result block only when that attempt has one', async () => {
      await log.append([
        message('first'),
        block('', 'thinking'),
        message('second'),
        block('', 'result', { attemptId: 'attempt-2' }),
      ]);
      expect(await log.agentText(1, 'implement', 'attempt-1')).toEqual(['first', 'second']);
      expect(await log.hasResult(1, 'implement', 'attempt-1')).toBe(false);
      expect(await log.hasResult(1, 'implement', 'attempt-2')).toBe(true);
      expect(await log.hasResult(1, 'plan', 'attempt-2')).toBe(false);
      await log.append([block('done', 'result')]);
      expect(await log.hasResult(1, 'implement', 'attempt-1')).toBe(true);
    });
  });

  describe('launch state', () => {
    const agent = (fields: object) => event(1, { step: 'code-review-code' as StepName, ...fields });
    const launched = (overrides: object = {}) =>
      agent({
        kind: 'agent.launched',
        runtime: 'claude',
        model: 'm',
        tools: 'read',
        chatId: null,
        resumed: false,
        ...overrides,
      });
    const status = (overrides: object = {}) =>
      agent({ kind: 'agent.block', block: 'status', type: 'x', text: 'exit 0', ...overrides });
    const state = (attemptId = 'attempt-1', step = 'code-review-code') => log.launchState(1, step, attemptId);

    it('is none, launched and ended as one attempt records its launch and the end of its process', async () => {
      expect(await state()).toBe('none');
      await log.append([event(1, { step: 'code-review-code' as StepName })]);
      expect(await state()).toBe('none');
      await log.append([launched()]);
      expect(await state()).toBe('launched');
      await log.append([status()]);
      expect(await state()).toBe('ended');
    });

    it('is launched again after a relaunch that follows an ended process', async () => {
      await log.append([launched(), status(), agent({ kind: 'agent.relaunched', reason: 'crash', chatId: 'c' })]);
      expect(await state()).toBe('launched');
    });

    it('does not count the events of another attempt or another step', async () => {
      await log.append([
        launched({ attemptId: 'attempt-2' }),
        status({ attemptId: 'attempt-2' }),
        launched({ step: 'code-review-behavior' }),
      ]);
      expect(await state()).toBe('none');
      expect(await state('attempt-2')).toBe('ended');
      expect(await state('attempt-1', 'code-review-behavior')).toBe('launched');
    });

    describe('launched steps', () => {
      const steps = ['code-review-code', 'code-review-behavior', 'code-review-tests'];
      const launchedIn = (attempts: string[], asked = steps) => log.launchedSteps(1, asked, attempts);

      it('gives the steps with a launch or a relaunch in the given attempts', async () => {
        await log.append([
          launched({ attemptId: 'attempt-2' }),
          agent({ kind: 'agent.relaunched', reason: 'crash', chatId: 'c', step: 'code-review-behavior' }),
        ]);
        expect(await launchedIn(['attempt-1', 'attempt-2'])).toEqual(
          new Set(['code-review-code', 'code-review-behavior']),
        );
      });

      it('leaves out a launch of another attempt, a step not asked for and a step with no launch event', async () => {
        await log.append([
          launched({ attemptId: 'attempt-2' }),
          launched({ step: 'code-review-behavior' }),
          status({ step: 'code-review-tests' }),
          agent({ kind: 'agent.message', text: 'hi', chars: 2, step: 'code-review-tests' }),
        ]);
        expect(await launchedIn(['attempt-1'], ['code-review-behavior', 'code-review-tests'])).toEqual(
          new Set(['code-review-behavior']),
        );
        expect(await launchedIn(['attempt-1'], ['code-review-code', 'code-review-tests'])).toEqual(new Set());
      });

      it('reads nothing for an empty list of steps or of attempts', async () => {
        await log.append([launched()]);
        const meter = meterDatabase(database.app.get(DataSource));
        const none = await meter.measure(async () => [await launchedIn(['attempt-1'], []), await launchedIn([])]);
        expect(none.result).toEqual([new Set(), new Set()]);
        expect(none.statements).toBe(0);
      });
    });
  });

  describe('commands', () => {
    const started = (seq: number, spanId: string, at: string, overrides: object = {}) =>
      event(seq, {
        kind: 'command.started',
        spanId,
        actor: 'server',
        repo: 'demo',
        cwd: '.',
        executable: 'git',
        args: ['status'],
        occurredAt: at,
        ...overrides,
      });
    const finished = (seq: number, spanId: string, durationMs: number, at: string) =>
      event(seq, {
        kind: 'command.finished',
        spanId,
        exitCode: 0,
        signal: null,
        durationMs,
        occurredAt: at,
      });
    const attemptStarted = (seq: number, at: string) =>
      event(seq, { kind: 'attempt.started', stepKind: 'server', agent: null, occurredAt: at });

    it('gives the latest command with no end and when it started', async () => {
      await log.append([
        started(1, 'a', '2026-01-01T00:00:01.000Z'),
        finished(2, 'a', 500, '2026-01-01T00:00:02.000Z'),
        started(3, 'b', '2026-01-01T00:00:03.000Z', { args: ['-C', 'x', 'push'] }),
        started(4, 'c', '2026-01-01T00:00:04.000Z', { executable: 'npm', args: ['test'] }),
      ]);
      expect(await log.openCommand(1, 'commit', 'attempt-1')).toEqual({
        command: 'npm test',
        since: '2026-01-01T00:00:04.000Z',
      });
    });

    it('gives no open command when every command ended or the attempt differs', async () => {
      await log.append([started(1, 'a', '2026-01-01T00:00:01.000Z'), finished(2, 'a', 5, '2026-01-01T00:00:02.000Z')]);
      expect(await log.openCommand(1, 'commit', 'attempt-1')).toBeNull();
      await log.append([started(3, 'b', '2026-01-01T00:00:03.000Z', { attemptId: 'attempt-2' })]);
      expect(await log.openCommand(1, 'commit', 'attempt-1')).toBeNull();
    });

    it('reads an attempt whose command output holds NUL', async () => {
      await log.append([
        started(1, 'a', '2026-01-01T00:00:01.000Z'),
        event(2, {
          kind: 'command.finished',
          spanId: 'a',
          exitCode: 0,
          signal: null,
          durationMs: 5,
          output: 'before\u0000after',
          occurredAt: '2026-01-01T00:00:02.000Z',
        }),
        event(3, {
          kind: 'agent.launched',
          runtime: 'claude',
          model: 'm',
          tools: 'read',
          chatId: null,
          resumed: false,
        }),
        event(4, { kind: 'agent.block', block: 'result', type: 'x', text: 'done' }),
        started(5, 'b', '2026-01-01T00:00:05.000Z'),
      ]);
      expect(await log.openCommand(1, 'commit', 'attempt-1')).toEqual({
        command: 'git status',
        since: '2026-01-01T00:00:05.000Z',
      });
      expect(await log.hasResult(1, 'commit', 'attempt-1')).toBe(true);
      expect(await log.launchState(1, 'commit', 'attempt-1')).toBe('launched');
      const finishedEvent = (await log.page(1, {})).events.find(({ kind }) => kind === 'command.finished');
      expect(finishedEvent).toMatchObject({ output: 'before\uFFFDafter' });
    });

    it('gives the slowest command that ran in the wait before an attempt, edges included', async () => {
      await log.append([
        started(1, 'early', '2025-12-31T23:59:59.000Z', { attemptId: 'before' }),
        finished(2, 'early', 900_000, '2026-01-01T00:00:10.000Z'),
        started(3, 'edge', '2026-01-01T00:00:00.000Z', { attemptId: 'before' }),
        finished(4, 'edge', 95_000, '2026-01-01T00:01:40.000Z'),
        started(5, 'slow', '2026-01-01T00:02:00.000Z', { attemptId: 'before', args: ['add', '-A'] }),
        finished(6, 'slow', 90_000, '2026-01-01T00:03:30.000Z'),
        started(7, 'unended', '2026-01-01T00:04:00.000Z', { attemptId: 'before' }),
        attemptStarted(8, '2026-01-01T00:05:00.000Z'),
        started(9, 'after', '2026-01-01T00:05:01.000Z'),
        finished(10, 'after', 900_000, '2026-01-01T00:05:02.000Z'),
      ]);
      expect(await log.slowestBefore(1, [{ attemptId: 'attempt-1', waitedMs: 299_999 }])).toEqual([
        { command: 'git add -A', ms: 90_000 },
      ]);
      expect(await log.slowestBefore(1, [{ attemptId: 'attempt-1', waitedMs: 300_000 }])).toEqual([
        { command: 'git status', ms: 95_000 },
      ]);
    });

    it('gives no slowest command for an attempt that has no first event', async () => {
      await log.append([started(1, 'a', '2026-01-01T00:00:01.000Z'), finished(2, 'a', 5, '2026-01-01T00:00:02.000Z')]);
      expect(await log.slowestBefore(1, [{ attemptId: 'attempt-1', waitedMs: 60_000 }])).toEqual([null]);
    });

    it('gives the slowest command of each of several waits in one statement, each from its own window', async () => {
      const later = (seq: number, at: string) =>
        event(seq, {
          kind: 'attempt.started',
          stepKind: 'server',
          agent: null,
          attemptId: 'attempt-2',
          occurredAt: at,
        });
      await log.append([
        started(1, 'one', '2026-01-01T00:00:10.000Z'),
        finished(2, 'one', 20_000, '2026-01-01T00:00:30.000Z'),
        attemptStarted(3, '2026-01-01T00:01:00.000Z'),
        started(4, 'two', '2026-01-01T00:02:10.000Z'),
        finished(5, 'two', 50_000, '2026-01-01T00:03:00.000Z'),
        later(6, '2026-01-01T00:03:30.000Z'),
        started(7, 'late', '2026-01-01T00:04:50.000Z'),
        finished(8, 'late', 900_000, '2026-01-01T00:05:10.000Z'),
      ]);
      const meter = meterDatabase(database.app.get(DataSource));
      const read = await meter.measure(() =>
        log.slowestBefore(1, [
          { attemptId: 'attempt-1', waitedMs: 60_000 },
          { attemptId: 'attempt-2', waitedMs: 120_000 },
          { attemptId: 'attempt-3', waitedMs: 30_000 },
        ]),
      );
      expect(read.result).toEqual([{ command: 'git status', ms: 20_000 }, { command: 'git status', ms: 50_000 }, null]);
      expect(read.statements).toBe(1);
    });

    it('reads nothing for no waits', async () => {
      const meter = meterDatabase(database.app.get(DataSource));
      const none = await meter.measure(() => log.slowestBefore(1, []));
      expect(none.result).toEqual([]);
      expect(none.statements).toBe(0);
    });
  });

  describe('live notification', () => {
    function announcing(): { log: StepEventLog; seen: unknown[]; hub: LiveHub } {
      const hub = new LiveHub();
      const seen: unknown[] = [];
      hub.onEvents((entry) => seen.push(entry));
      const announcer = new StepEventLog(
        database.clock,
        database.config,
        database.app.get(getRepositoryToken(StepEventEntity)),
        database.app.get(getRepositoryToken(RunEntity)),
        hub,
      );
      return { log: announcer, seen, hub };
    }

    it('announces every stored event with its seq, mapped as page() maps rows', async () => {
      const run = await database.app.get(RunRepository).openWaiting('run-1', '/target');
      const { log: announcer, seen } = announcing();
      await announcer.append([event(1, { runId: run.id })]);
      await announcer.append([event(1, { runId: run.id }), event(2, { runId: run.id, step: 'implement' })]);
      const stored = (await announcer.page(run.id, {})).events;
      expect(seen).toEqual([
        { key: 'run-1', events: stored.slice(0, 1) },
        { key: 'run-1', events: stored.slice(1) },
      ]);
      expect(stored.map((each) => each.seq)).toEqual([1, 2, 3]);
    });

    it('announces nothing when it replaces the agent events of an attempt', async () => {
      const run = await database.app.get(RunRepository).openWaiting('run-1', '/target');
      const { log: announcer, seen } = announcing();
      await announcer.replaceAgentEvents(run.id, 'implement', 'attempt-1', []);
      expect(seen).toEqual([]);
    });

    describe('the key of a run', () => {
      /** The statements that read the runs table. */
      const runReads = (sources: string[]) => sources.filter((source) => /FROM "runs"/i.test(source));

      it('is read from its key column once, and a second append reads no run', async () => {
        const run = await database.app.get(RunRepository).openWaiting('run-1', '/target');
        const { log: announcer, seen } = announcing();
        const meter = meterDatabase(database.app.get(DataSource));
        const first = await meter.measure(() => announcer.append([event(1, { runId: run.id })]));
        const second = await meter.measure(() => announcer.append([event(1, { runId: run.id })]));
        expect(runReads(first.sources)).toHaveLength(1);
        expect(runReads(first.sources)[0]).not.toContain('prompt');
        expect(runReads(second.sources)).toEqual([]);
        expect(seen.map((entry) => (entry as { key: string }).key)).toEqual(['run-1', 'run-1']);
      });

      it('is read again after the run was removed, and a removal of another run keeps it', async () => {
        const run = await database.app.get(RunRepository).openWaiting('run-1', '/target');
        const { log: announcer, hub } = announcing();
        const meter = meterDatabase(database.app.get(DataSource));
        await announcer.append([event(1, { runId: run.id })]);
        hub.changed({ kind: 'removed', key: 'run-2' });
        const kept = await meter.measure(() => announcer.append([event(1, { runId: run.id })]));
        hub.changed({ kind: 'removed', key: 'run-1' });
        const again = await meter.measure(() => announcer.append([event(1, { runId: run.id })]));
        expect(runReads(kept.sources)).toEqual([]);
        expect(runReads(again.sources)).toHaveLength(1);
      });

      it('is not held for a run without a row, which is read again at the next append', async () => {
        const { log: announcer, seen } = announcing();
        const meter = meterDatabase(database.app.get(DataSource));
        await announcer.append([event(1, { runId: 99 })]);
        const next = await meter.measure(() => announcer.append([event(1, { runId: 99 })]));
        expect(runReads(next.sources)).toHaveLength(1);
        expect(seen).toEqual([]);
      });

      it('is not held when the run was removed while its key was read', async () => {
        const run = await database.app.get(RunRepository).openWaiting('run-1', '/target');
        const hub = new LiveHub();
        const real = database.app.get<Repository<RunEntity>>(getRepositoryToken(RunEntity));
        const overtaken = Object.create(real) as Repository<RunEntity>;
        overtaken.findOne = async (options) => {
          const found = await real.findOne(options);
          hub.changed({ kind: 'removed', key: 'run-1' });
          return found;
        };
        const announcer = new StepEventLog(
          database.clock,
          database.config,
          database.app.get(getRepositoryToken(StepEventEntity)),
          overtaken,
          hub,
        );
        const meter = meterDatabase(database.app.get(DataSource));
        await announcer.append([event(1, { runId: run.id })]);
        const next = await meter.measure(() => announcer.append([event(1, { runId: run.id })]));
        expect(runReads(next.sources)).toHaveLength(1);
      });
    });

    it('announces nothing for an empty batch or a run without a row', async () => {
      const { log: announcer, seen } = announcing();
      await announcer.append([]);
      await announcer.append([event(1, { runId: 99 })]);
      expect(seen).toEqual([]);
      expect(await announcer.lastSeq(99)).toBe(1);
    });
  });
});
