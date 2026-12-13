import { DataSource } from 'typeorm';
import type { CallStart, RequestUsage } from './agent-call';
import { AgentCallRepository } from './agent-call.repository';
import { AgentCallTextRepository } from './agent-call-text.repository';
import { meterDatabase } from '../../api/sqlite-meter.spec-helpers';
import { seedPastPing } from '../past-ping.spec-helpers';
import { repositoryDatabase } from '../repository.spec-helpers';
import { RunRepository } from '../runs/run.repository';

const AT = '2026-11-26T10:00:00.000Z';
const LATER = '2026-11-26T10:05:00.000Z';

function start(values: Partial<CallStart> = {}): CallStart {
  return {
    kind: 'call',
    startedAt: AT,
    resumed: false,
    runtime: 'claude',
    model: 'claude-opus-5-5',
    requestText: 'do it',
    runKey: 'run-1',
    step: 'implement',
    chatId: 'chat-1',
    ...values,
  };
}

function request(values: Partial<RequestUsage> = {}): RequestUsage {
  return {
    model: 'claude-opus-5-5',
    input: 10,
    cacheRead: 100,
    cacheWrite: 20,
    output: 5,
    usd: 0.5,
    price: { input: 5, output: 25 },
    ...values,
  };
}

async function withLog(test: (log: AgentCallRepository, data: DataSource) => Promise<void>): Promise<void> {
  const db = await repositoryDatabase();
  try {
    await test(db.app.get(AgentCallRepository), db.app.get(DataSource));
  } finally {
    await db.close();
  }
}

const end = { endKind: 'done', finishedAt: LATER, durationMs: 300000, responseText: 'ok' } as const;

describe('AgentCallRepository', () => {
  it('moves the kept spend and tokens of the row run and of its turn with each request', async () => {
    const db = await repositoryDatabase();
    try {
      const data = db.app.get(DataSource);
      const log = db.app.get(AgentCallRepository);
      await db.app.get(RunRepository).begin('run-1', 'implement');
      await data.query(
        `INSERT INTO backlog_turns (backlog_id, turn_key, status, runtime, model, usd, created_at)
         VALUES (1, 'turn-1', 'running', 'claude', 'opus', 0, ?)`,
        [AT],
      );
      const id = await log.open(start({ turnKey: 'turn-1' }));
      await log.addRequest(id, request());
      await log.addRequest(id, request({ input: 1, cacheRead: 2, cacheWrite: 3, output: 4, usd: 0.25 }));
      const [run] = await data.query(`SELECT spent_usd AS usd, tokens FROM runs WHERE key = 'run-1'`);
      const [turn] = await data.query(`SELECT usd, tokens_in AS tokensIn, tokens_out AS tokensOut FROM backlog_turns`);
      expect(run).toEqual({ usd: 0.75, tokens: 135 + 10 });
      expect(turn).toEqual({ usd: 0.75, tokensIn: 136, tokensOut: 9 });
      const [row] = await data.query(`SELECT kept FROM agent_exchanges WHERE id = ?`, [id]);
      expect(row.kept).toBe(1);
    } finally {
      await db.close();
    }
  });

  it('moves no figure for a row with neither a run nor a turn', () =>
    withLog(async (log, data) => {
      const id = await log.open(start({ runKey: undefined }));
      await log.addRequest(id, request());
      expect(await data.query(`SELECT COUNT(*) AS n FROM runs WHERE spent_usd <> 0 OR tokens <> 0`)).toEqual([
        { n: 0 },
      ]);
    }));

  it('moves neither the row nor the figures when a write of the request fails', async () => {
    const db = await repositoryDatabase();
    try {
      const data = db.app.get(DataSource);
      const log = db.app.get(AgentCallRepository);
      await db.app.get(RunRepository).begin('run-1', 'implement');
      const id = await log.open(start());
      await data.query(
        `CREATE TRIGGER refuse_figures BEFORE UPDATE OF spent_usd ON runs BEGIN SELECT RAISE(ABORT, 'refused'); END`,
      );
      await expect(log.addRequest(id, request())).rejects.toThrow('refused');
      expect(
        await data.query(`SELECT own_usd AS usd, output_tokens AS output FROM agent_exchanges WHERE id = ?`, [id]),
      ).toEqual([{ usd: 0, output: 0 }]);
      expect(await data.query(`SELECT spent_usd AS usd, tokens FROM runs WHERE key = 'run-1'`)).toEqual([
        { usd: 0, tokens: 0 },
      ]);
    } finally {
      await db.close();
    }
  });

  it('opens a running row with its request', () =>
    withLog(async (log) => {
      const id = await log.open(start({ plannerLevel: 'run', purpose: 'plan', startReason: 'first' }));
      const row = await log.lastCallOfChat('chat-1');
      expect(row).toMatchObject({
        id,
        kind: 'call',
        endKind: 'running',
        finishedAt: '',
        stepStatId: 0,
        runKey: 'run-1',
        plannerLevel: 'run',
        purpose: 'plan',
        startReason: 'first',
        resumed: 0,
        ownUsd: 0,
      });
    }));

  it('keeps the prompt and the answer of a call apart from its row, and reads them back by the call id', () =>
    withLog(async (log, data) => {
      const texts = new AgentCallTextRepository(data);
      const id = await log.open(start());
      expect(await texts.textsOf([id])).toEqual(new Map([[id, { request: 'do it', response: '' }]]));
      await log.finish(id, end);
      expect(await texts.textsOf([id])).toEqual(new Map([[id, { request: 'do it', response: 'ok' }]]));
      expect(await texts.withText([id, id + 1])).toEqual(new Set([id]));
      expect(Object.keys((await log.row(id)) ?? {})).not.toContain('requestText');
    }));

  it('stores no texts row for a helper call with no prompt and no answer', () =>
    withLog(async (log, data) => {
      const id = await log.open(start({ kind: 'helper', requestText: '' }));
      await log.finish(id, { ...end, responseText: '' });
      expect(await new AgentCallTextRepository(data).withText([id])).toEqual(new Set());
    }));

  it('removes the texts of the calls of a stored visit and no others', () =>
    withLog(async (log, data) => {
      const texts = new AgentCallTextRepository(data);
      const linked = await log.open(start());
      const other = await log.open(start());
      await log.linkVisit([linked], 7);
      await texts.removeOfStats([7]);
      expect(await texts.withText([linked, other])).toEqual(new Set([other]));
    }));

  it('adds up spend and tokens without reading a text of any call', () =>
    withLog(async (log, data) => {
      const meter = meterDatabase(data);
      const id = await log.open(start({ turnKey: 'turn-1' }));
      await log.addRequest(id, request());
      await log.finish(id, end);
      const measured = await meter.measure(async () => ({
        run: await log.spendOfRun('run-1'),
        tokens: await log.tokensOfRun('run-1'),
        turn: await log.spendOfTurn('turn-1'),
        turnTokens: await log.turnTokens('turn-1'),
        chat: await log.spendOfChat('chat-1'),
        runs: await log.spendOfRuns(['run-1']),
      }));
      expect(measured.result).toEqual({
        run: 0.5,
        tokens: 135,
        turn: 0.5,
        turnTokens: { tokensIn: 130, tokensOut: 5 },
        chat: 0.5,
        runs: new Map([['run-1', 0.5]]),
      });
      expect(measured.sources.length).toBeGreaterThan(0);
      expect(measured.sources.join(' ')).not.toContain('agent_exchange_texts');
      expect(measured.strings).not.toContain('do it');
      expect(measured.strings).not.toContain('ok');
    }));

  it('persists each request at once, merging a model into one usage entry', () =>
    withLog(async (log) => {
      const id = await log.open(start());
      await log.addRequest(id, request());
      expect(await log.spendOfRun('run-1')).toBe(0.5);
      await log.addRequest(id, request({ usd: 0.25 }));
      await log.addRequest(
        id,
        request({ model: 'claude-sonnet-5-5', input: 1, cacheRead: 0, cacheWrite: 0, output: 1, usd: 0.1 }),
      );
      const row = await log.lastCallOfChat('chat-1');
      expect(row).toMatchObject({ inputTokens: 21, cacheReadTokens: 200, cacheWriteTokens: 40, outputTokens: 11 });
      expect(row?.ownUsd).toBeCloseTo(0.85);
      const usage = JSON.parse(row?.usage ?? '[]') as { model: string; input: number; usd: number }[];
      expect(usage.map((entry) => [entry.model, entry.input])).toEqual([
        ['claude-opus-5-5', 20],
        ['claude-sonnet-5-5', 1],
      ]);
      expect(Object.keys(JSON.parse(row?.prices ?? '{}'))).toEqual(['claude-opus-5-5', 'claude-sonnet-5-5']);
    }));

  it('says an opened row has its sums from the stream lines, and marks only the named rows final', () =>
    withLog(async (log) => {
      const first = await log.open(start());
      const second = await log.open(start({ kind: 'helper', parentId: first, chatId: undefined }));
      await log.addRequest(first, request());
      const usageFrom = async (): Promise<unknown[]> => (await log.rowsOfVisit(0)).map((row) => row.usageFrom);
      expect(await usageFrom()).toEqual(['lines', 'lines']);
      await log.markUsageFinal([first]);
      expect(await usageFrom()).toEqual(['final', 'lines']);
      expect((await log.rowsOfVisit(0)).map((row) => [row.id, row.outputTokens])).toEqual([
        [first, 5],
        [second, 0],
      ]);
    }));

  it('keeps what the first request read from the cache, once', () =>
    withLog(async (log) => {
      const id = await log.open(start());
      expect((await log.lastCallOfChat('chat-1'))?.firstCacheReadTokens).toBeNull();
      await log.addRequest(id, request({ cacheRead: 100 }));
      await log.addRequest(id, request({ cacheRead: 300 }));
      expect(await log.lastCallOfChat('chat-1')).toMatchObject({ firstCacheReadTokens: 100, cacheReadTokens: 400 });
    }));

  it('loses nothing when requests are added at the same time', () =>
    withLog(async (log) => {
      const id = await log.open(start());
      await Promise.all(Array.from({ length: 20 }, () => log.addRequest(id, request({ usd: 1, output: 1 }))));
      const row = await log.lastCallOfChat('chat-1');
      expect(row).toMatchObject({ outputTokens: 20, ownUsd: 20 });
      expect(JSON.parse(row?.usage ?? '[]')).toHaveLength(1);
    }));

  it('finishes a row with its end, response and the totals the CLI reported', () =>
    withLog(async (log) => {
      const id = await log.open(start());
      await log.addRequest(id, request());
      await log.finish(id, {
        ...end,
        endKind: 'limit',
        limitWindow: 'five-hour',
        limitResetsAt: '2026-11-26T15:00:00.000Z',
        reported: { usd: 7, tokensIn: 700, tokensOut: 70 },
      });
      expect(await log.lastCallOfChat('chat-1')).toMatchObject({
        endKind: 'limit',
        limitWindow: 'five-hour',
        limitResetsAt: '2026-11-26T15:00:00.000Z',
        finishedAt: LATER,
        durationMs: 300000,
        reportedUsd: 7,
        ownUsd: 0.5,
      });
    }));

  it('stores the ties of a turn', () =>
    withLog(async (log) => {
      const id = await log.open(start({ runKey: undefined, turnKey: 'turn-1' }));
      await log.setTies(id, [{ task: 'a-task', general: true }]);
      expect(JSON.parse((await log.lastCallOfChat('chat-1'))?.ties ?? '[]')).toEqual([
        { task: 'a-task', general: true },
      ]);
    }));

  it('links exactly the given rows to a visit', () =>
    withLog(async (log) => {
      const first = await log.open(start({ attemptId: 'a1', chatId: 'c-first' }));
      const second = await log.open(start({ attemptId: 'a1', chatId: 'c-second' }));
      const third = await log.open(start({ attemptId: 'a1', chatId: 'c-third' }));
      await log.linkVisit([], 9);
      expect(await log.rowsOfAttempt('a1')).toHaveLength(3);
      await log.linkVisit([first, third], 9);
      expect((await log.rowsOfAttempt('a1')).map((row) => row.id)).toEqual([second]);
    }));

  it('closes the open rows of an attempt only and keeps their cost', () =>
    withLog(async (log) => {
      const open = await log.open(start({ attemptId: 'a1', chatId: 'c-open' }));
      await log.addRequest(open, request());
      const done = await log.open(start({ attemptId: 'a1', chatId: 'c-done' }));
      await log.finish(done, end);
      const other = await log.open(start({ attemptId: 'a2', chatId: 'c-other' }));
      await log.closeLeftOpen({ attemptId: 'a1' }, LATER);
      expect(await log.lastCallOfChat('c-open')).toMatchObject({
        endKind: 'failed',
        errorText: 'process died',
        finishedAt: LATER,
        ownUsd: 0.5,
      });
      expect((await log.lastCallOfChat('c-done'))?.endKind).toBe('done');
      expect(await log.lastCallOfChat('c-other')).toMatchObject({ id: other, endKind: 'running' });
    }));

  it('closes the open rows of a backlog turn only', () =>
    withLog(async (log) => {
      await log.open(start({ runKey: undefined, turnKey: 'turn-1', chatId: 'c-turn' }));
      await log.open(start({ runKey: undefined, turnKey: 'turn-2', chatId: 'c-turn-2' }));
      await log.closeLeftOpen({ turnKey: 'turn-1' }, LATER);
      expect((await log.lastCallOfChat('c-turn'))?.endKind).toBe('failed');
      expect((await log.lastCallOfChat('c-turn-2'))?.endKind).toBe('running');
    }));

  it('takes the last call of a chat without the mark where its pings stopped', () =>
    withLog(async (log, data) => {
      const call = await log.open(start());
      await seedPastPing(data, {
        chatId: 'chat-1',
        previousId: call,
        startedAt: LATER,
        runKey: 'run-1',
        stopReason: 'cap-reached',
      });
      expect((await log.lastCallOfChat('chat-1'))?.id).toBe(call);
      expect(await log.lastCallOfChat('chat-none')).toBeNull();
    }));

  it('sums the spend and tokens of a run over calls, helpers and pings, cache tokens included', () =>
    withLog(async (log, data) => {
      const call = await log.open(start());
      await log.addRequest(call, request());
      const helper = await log.open(start({ kind: 'helper', parentId: call, chatId: 'c-helper' }));
      await log.addRequest(helper, request({ usd: 0.25, input: 1, cacheRead: 2, cacheWrite: 3, output: 4 }));
      const pinged = await seedPastPing(data, { chatId: 'chat-1', previousId: call, startedAt: AT, runKey: 'run-1' });
      await log.addRequest(pinged, request({ usd: 0.125, input: 0, cacheRead: 100, cacheWrite: 0, output: 1 }));
      await log.open(start({ runKey: 'run-2', chatId: 'c-run-2' }));
      expect(await log.spendOfRun('run-1')).toBe(0.875);
      expect(await log.tokensOfRun('run-1')).toBe(135 + 10 + 101);
      expect(await log.spendOfRun('run-none')).toBe(0);
      expect(await log.tokensOfRun('run-none')).toBe(0);
    }));

  it('sums the spend of a backlog turn and of a chat', () =>
    withLog(async (log) => {
      const turn = await log.open(start({ runKey: undefined, turnKey: 'turn-1', chatId: 'c-turn' }));
      await log.addRequest(turn, request({ usd: 0.75 }));
      const resumed = await log.open(start({ chatId: 'chat-1', resumed: true }));
      await log.addRequest(resumed, request({ usd: 1 }));
      const again = await log.open(start({ chatId: 'chat-1', resumed: true }));
      await log.addRequest(again, request({ usd: 2 }));
      expect(await log.spendOfTurn('turn-1')).toBe(0.75);
      expect(await log.spendOfTurn('turn-2')).toBe(0);
      expect(await log.spendOfChat('chat-1')).toBe(3);
      expect(await log.lastCallOfChat('chat-1')).toMatchObject({ id: again });
    }));

  it('keeps the prompt size of the last request on the row', () =>
    withLog(async (log) => {
      const id = await log.open(start());
      expect((await log.lastCallOfChat('chat-1'))?.lastPromptTokens).toBeNull();
      await log.addRequest(id, request({ input: 10, cacheRead: 100, cacheWrite: 20 }));
      await log.addRequest(id, request({ input: 1, cacheRead: 300, cacheWrite: 4 }));
      expect((await log.lastCallOfChat('chat-1'))?.lastPromptTokens).toBe(305);
      await log.addRequest(id, request({ usd: 1 }), null);
      expect((await log.lastCallOfChat('chat-1'))?.lastPromptTokens).toBe(305);
      await log.addRequest(id, request({ output: 9 }), 400);
      expect((await log.lastCallOfChat('chat-1'))?.lastPromptTokens).toBe(400);
    }));

  it('splits the tokens a turn read from the tokens it wrote', () =>
    withLog(async (log) => {
      const first = await log.open(start({ runKey: undefined, turnKey: 'turn-1', chatId: 'c-a' }));
      await log.addRequest(first, request({ input: 10, cacheRead: 100, cacheWrite: 20, output: 5 }));
      const second = await log.open(start({ runKey: undefined, turnKey: 'turn-1', chatId: 'c-b' }));
      await log.addRequest(second, request({ input: 1, cacheRead: 2, cacheWrite: 3, output: 4 }));
      expect(await log.turnTokens('turn-1')).toEqual({ tokensIn: 136, tokensOut: 9 });
      expect(await log.turnTokens('turn-none')).toEqual({ tokensIn: 0, tokensOut: 0 });
    }));

  it('reads the rows of an attempt that no visit holds yet', () =>
    withLog(async (log) => {
      const linked = await log.open(start({ attemptId: 'a1', chatId: 'c-linked' }));
      await log.addRequest(linked, request({ usd: 1 }));
      const open = await log.open(start({ attemptId: 'a1', chatId: 'c-open' }));
      await log.addRequest(open, request({ usd: 0.5 }));
      await log.linkVisit([linked], 4);
      expect((await log.rowsOfAttempt('a1')).map((row) => row.id)).toEqual([open]);
      expect(await log.spendOfRun('run-1')).toBe(1.5);
    }));
  it('sums the cost of several runs in one read and leaves out a run with no row', () =>
    withLog(async (log) => {
      await log.addRequest(await log.open(start({ runKey: 'run-a' })), request({ usd: 1 }));
      await log.addRequest(await log.open(start({ runKey: 'run-a', chatId: 'chat-2' })), request({ usd: 2 }));
      await log.addRequest(await log.open(start({ runKey: 'run-b', chatId: 'chat-3' })), request({ usd: 4 }));
      expect(await log.spendOfRuns(['run-a', 'run-b', 'run-c'])).toEqual(
        new Map([
          ['run-a', 3],
          ['run-b', 4],
        ]),
      );
      expect(await log.spendOfRuns([])).toEqual(new Map());
    }));

  it('reads the rows linked to a stored visit, in order', () =>
    withLog(async (log) => {
      const first = await log.open(start());
      const second = await log.open(start({ chatId: 'chat-2' }));
      await log.open(start({ chatId: 'chat-3' }));
      await log.linkVisit([second, first], 7);
      expect((await log.rowsOfVisit(7)).map((row) => row.id)).toEqual([first, second]);
    }));
});
