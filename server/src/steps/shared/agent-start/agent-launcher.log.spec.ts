import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import Joi from 'joi';
import { DataSource } from 'typeorm';
import { defineResult } from '../../../agent-result/result-definition';
import type { AgentRunResult } from '../../../agent/run/result';
import type { AgentProcessRunner, AgentRunInput } from '../../../agent/run/runner';
import { RunStop } from '../../../agent/run/stop';
import { AttemptMeter } from '../../../agent/run/attempt';
import { requestsOfStream } from '../../../agent/stream/requests';
import { type PricedRequest, RequestLedger } from '../../../agent/stream/request-usage';
import { NO_USAGE } from '../../../agent/stream/since-recorded';
import { readStreamLine } from '../../../agent/stream/stream';
import { runtimeFor } from '../../../integrations/agent-runtime/agent-runtime.registry';
import {
  FINAL_USAGE_LINES,
  FINAL_USAGE_MODEL,
  FINAL_USAGE_PRICES,
} from '../../../testing/final-usage-stream.spec-helpers';
import { REASON } from '../../../contract/reasons/reason-words';
import { AgentCallRepository } from '../../../history/agent-calls/agent-call.repository';
import { AgentCallTextRepository } from '../../../history/agent-calls/agent-call-text.repository';
import { AgentExchangeEntity } from '../../../history/entities';
import { BacklogChatRepository } from '../../../history/backlog/chat.repository';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { repositoryDatabase } from '../../../history/repository.spec-helpers';
import { RunRepository } from '../../../history/runs/run.repository';
import { sessionHome } from '../../../history/accounts/session-group';
import { seedPastPing } from '../../../history/past-ping.spec-helpers';
import { VisitStartRepository } from '../../../history/visits/visit-start.repository';
import { agentStateDir } from '../../../sandbox/launch/launch';
import { emptyResult, resultAnswer } from '../../../testing/result-answer';
import { AgentCallRecorder } from './agent-call-recorder';
import type { AgentLaunchRequest } from './agent-launch-request';
import { AgentLauncher } from './agent-launcher';
import { CallContexts } from './call-context';

const definition = defineResult('sample', Joi.object({ items: Joi.array().items(Joi.string()).required() }));
const PRICE = { inputPerMillion: 1, outputPerMillion: 1, cacheReadPerMillion: 0.1, cacheWritePerMillion: 1 };
const AT = '2026-01-01T00:00:00.000Z';

/** One model request as the stream reports it. */
function modelRequest(messageId: string, over: Partial<PricedRequest> = {}): PricedRequest {
  return {
    messageId,
    model: 'opus',
    parentToolUseId: null,
    input: 10,
    cacheRead: 100,
    cacheWrite: 0,
    output: 5,
    usd: 0.01,
    price: PRICE,
    ...over,
  };
}

/** What the agent process returns: a clean exit in chat `chat-1`, unless the spec says otherwise. */
function ended(over: Partial<AgentRunResult> = {}): AgentRunResult {
  return {
    ...emptyResult('time', 0, 1, AT),
    killReason: null,
    chatId: 'chat-1',
    usd: 0.01,
    responseText: 'done',
    ...over,
  };
}

/** What a fake agent does for one launch: it streams its requests, then returns its result or throws. */
type Behavior = (input: AgentRunInput) => AgentRunResult | Promise<AgentRunResult>;

const streams =
  (requests: PricedRequest[], result: AgentRunResult = ended()): Behavior =>
  (input) => {
    requests.forEach((request) => input.onRequest?.(request));
    return result;
  };

async function harness(script: Behavior[], failover?: unknown) {
  const db = await repositoryDatabase();
  const root = mkdtempSync(join(tmpdir(), 'swarmloop-call-log-'));
  const calls = db.app.get(AgentCallRepository);
  const contexts = new CallContexts(
    db.app.get(RunRepository),
    db.app.get(BacklogRepository),
    db.app.get(BacklogChatRepository),
    db.app.get(VisitStartRepository),
  );
  const recorder = new AgentCallRecorder(
    calls,
    db.app.get(RunRepository),
    db.app.get(BacklogChatRepository),
    contexts,
    db.clock,
  );
  const runStop = new RunStop();
  const inputs: AgentRunInput[] = [];
  const agent = {
    run: async (input: AgentRunInput) => {
      inputs.push(input);
      const result = await (script.shift() ?? streams([]))(input);
      if (result.chatId) {
        // What the runner leaves after a launch that is a visit: the chat the next launch of the step resumes.
        mkdirSync(agentStateDir(root, input.runKey, sessionHome(input.step)), { recursive: true });
        writeFileSync(
          input.sessionFile,
          JSON.stringify({ runtime: input.runtime, chatId: result.chatId, resumed: true, completed: true, usd: 0 }),
        );
      }
      return result;
    },
  } as unknown as AgentProcessRunner;
  const launcher = new AgentLauncher(agent, runStop, failover as never, undefined, undefined, recorder);
  const run = await db.app.get(RunRepository).openWaiting('run-1', '/target');
  const request = (over: Partial<AgentLaunchRequest> = {}): AgentLaunchRequest => ({
    root,
    run: { id: run.id, agentCalls: 0, spentUsd: 0, activeAttempt: 'attempt-1' },
    key: 'run-1',
    step: 'implement',
    mode: 'agent',
    tools: 'write',
    runtime: 'claude',
    model: 'opus',
    effort: 'high',
    timeLimitMs: 1000,
    prompt: 'go',
    workspace: root,
    mounts: [],
    ...over,
  });
  const rows = (): Promise<AgentExchangeEntity[]> =>
    db.app
      .get(DataSource)
      .getRepository(AgentExchangeEntity)
      .find({ order: { id: 'ASC' } });
  const texts = db.app.get(AgentCallTextRepository);
  return { db, launcher, request, rows, texts, inputs, calls, recorder, run, runStop };
}

type Harness = Awaited<ReturnType<typeof harness>>;

async function withHarness(script: Behavior[], test: (h: Harness) => Promise<void>, failover?: unknown): Promise<void> {
  const h = await harness(script, failover);
  try {
    await test(h);
  } finally {
    await h.db.close();
  }
}

describe('the log the launcher writes', () => {
  describe('one row for each kind of call', () => {
    const kinds: [string, Partial<AgentLaunchRequest>, Record<string, unknown>][] = [
      ['a step visit', { step: 'implement' }, { step: 'implement', startReason: 'first', purpose: null }],
      ['a reviewer', { step: 'code-review-quality' }, { step: 'code-review-quality', startReason: 'first' }],
      ['the review report', { step: 'code-review-report', resume: false }, { step: 'code-review-report' }],
      [
        'a planner answer',
        { step: 'plan', call: { purpose: 'answer-part' } },
        { step: 'plan', purpose: 'answer-part', plannerLevel: 'run', startReason: 'message' },
      ],
      [
        'a merge look',
        { step: 'plan', call: { purpose: 'merge-look' } },
        { step: 'plan', purpose: 'merge-look', plannerLevel: 'run', startReason: 'merge' },
      ],
    ];

    it.each(kinds)('%s leaves one row with its facts', async (_name, extra, expected) => {
      await withHarness([streams([modelRequest('m1')])], async ({ launcher, request, rows, texts }) => {
        const launched = await launcher.launch(request(extra));
        const [row, ...others] = await rows();
        expect(others).toEqual([]);
        expect(row).toMatchObject({
          kind: 'call',
          runKey: 'run-1',
          runtime: 'claude',
          model: 'opus',
          effort: 'high',
          attemptId: 'attempt-1',
          endKind: 'done',
          chatId: 'chat-1',
          resumed: 0,
          inputTokens: 10,
          cacheReadTokens: 100,
          outputTokens: 5,
          ownUsd: 0.01,
          ...expected,
        });
        expect((await texts.textsOf([row.id])).get(row.id)).toEqual({ request: 'go', response: 'done' });
        expect(JSON.parse(row.usage ?? '[]')).toEqual([
          { model: 'opus', input: 10, cacheRead: 100, cacheWrite: 0, output: 5, usd: 0.01 },
        ]);
        expect(launched.callIds).toEqual([row.id]);
      });
    });

    it('a return from a step starts as a return', async () => {
      await withHarness([streams([modelRequest('m1')])], async ({ db, launcher, request, rows, run }) => {
        await db.app.get(VisitStartRepository).note({
          runId: run.id,
          step: 'implement',
          attemptId: 'attempt-1',
          startedBy: 'machine',
          level: null,
          inputDigest: null,
          startReason: REASON.returned,
          rerunUnfinished: false,
          createdAt: AT,
        });
        await launcher.launch(request());
        expect((await rows())[0].startReason).toBe('return:implement');
      });
    });

    it("a backlog planner's turn leaves one row under its turn key, with the backlog planner's level", async () => {
      await withHarness([streams([modelRequest('m1')])], async ({ launcher, request, rows }) => {
        await launcher.launch(
          request({
            key: 'turn-1',
            step: 'backlog-plan',
            run: { id: 9, agentCalls: 0, spentUsd: 0, activeAttempt: null },
          }),
        );
        const [row, ...others] = await rows();
        expect(others).toEqual([]);
        expect(row).toMatchObject({
          turnKey: 'turn-1',
          runKey: null,
          step: 'backlog-plan',
          plannerLevel: 'backlog',
          purpose: 'backlog-turn',
          startReason: 'message',
          ownUsd: 0.01,
        });
      });
    });
  });

  it('writes a follow-up as its own row of the same chat, linked to the call it follows', async () => {
    const wrong = streams([modelRequest('m1')], ended({ responseText: 'no block' }));
    const fixed = streams(
      [modelRequest('m2', { usd: 0.02 })],
      ended({ responseText: resultAnswer('ok', { items: ['a'] }) }),
    );
    await withHarness([wrong, fixed], async ({ launcher, request, rows }) => {
      const launched = await launcher.launch(request({ result: definition }));
      const [first, second] = await rows();
      expect(second).toMatchObject({ startReason: 'follow-up', previousId: first.id, chatId: 'chat-1', resumed: 1 });
      expect(first.startReason).toBe('first');
      expect(launched.callIds).toEqual([first.id, second.id]);
    });
  });

  it('writes a helper as its own row linked to its parent, and keeps its cost out of the parent', async () => {
    const requests = [
      modelRequest('m1'),
      modelRequest('h1', { model: 'sonnet', parentToolUseId: 'tool-1', usd: 0.4, input: 1, cacheRead: 0, output: 2 }),
      modelRequest('m2', { usd: 0.03 }),
    ];
    await withHarness([streams(requests)], async ({ launcher, request, rows }) => {
      const launched = await launcher.launch(request());
      const [parent, helper] = await rows();
      expect(helper).toMatchObject({
        kind: 'helper',
        parentId: parent.id,
        model: 'sonnet',
        ownUsd: 0.4,
        endKind: 'done',
      });
      expect(parent.ownUsd).toBeCloseTo(0.04, 9);
      expect(JSON.parse(parent.usage ?? '[]')).toHaveLength(1);
      expect(launched.callIds).toEqual([parent.id, helper.id]);
    });
  });

  it('counts a message id that onRequest reports twice once, with its latest usage', async () => {
    const requests = [
      modelRequest('m1', { output: 5, usd: 0.01 }),
      modelRequest('m1', { output: 50, usd: 0.05 }),
      modelRequest('m2', { usd: 0.02 }),
    ];
    await withHarness([streams(requests)], async ({ launcher, request, rows }) => {
      await launcher.launch(request());
      const [row] = await rows();
      expect(row.ownUsd).toBeCloseTo(0.07, 9);
      expect(row.outputTokens).toBe(55);
      expect(JSON.parse(row.usage ?? '[]')).toEqual([
        expect.objectContaining({ model: 'opus', output: 55, input: 20 }),
      ]);
    });
  });

  it('keeps the whole prompt size of the last request when its message id is reported again', async () => {
    const requests = [modelRequest('m1', { output: 5, usd: 0.01 }), modelRequest('m1', { output: 50, usd: 0.05 })];
    await withHarness([streams(requests)], async ({ launcher, request, rows }) => {
      await launcher.launch(request());
      expect((await rows())[0].lastPromptTokens).toBe(110);
    });
  });

  it("records a resumed call's own cost, not the running total the runtime reports", async () => {
    const total = (usd: number, reported: number) =>
      ended({ usd, reported: { usd: reported, tokensIn: 1, tokensOut: 1 } });
    const first = streams([modelRequest('m1', { usd: 1 })], total(1, 1));
    const second = streams([modelRequest('m2', { usd: 0.3 })], total(0.3, 1.3));
    await withHarness([first, second], async ({ launcher, request, rows, inputs }) => {
      await launcher.launch(request());
      await launcher.launch(request());
      const [one, two] = await rows();
      expect(two).toMatchObject({ resumed: 1, previousId: one.id, ownUsd: 0.3, reportedUsd: 1.3 });
      expect(two.chatIdleMin).toBe(0);
      // The launch is told what the chat holds: its cost so far and what its last call reported.
      expect(inputs[1]).toMatchObject({ chatSpentUsd: 1, prior: { usd: 1, tokensIn: 1, tokensOut: 1 }, spentUsd: 1 });
    });
  });

  it("links the call after a stop of the chat's pings to the chat's last call, not to the stop", async () => {
    await withHarness([streams([modelRequest('m1')]), streams([modelRequest('m2')])], async (h) => {
      await h.launcher.launch(h.request());
      const [first] = await h.rows();
      h.db.clock.advance(30 * 60_000);
      await seedPastPing(h.db.app.get(DataSource), {
        chatId: 'chat-1',
        previousId: first.id,
        startedAt: h.db.clock.iso(),
        runKey: 'run-1',
        stopReason: 'cap-reached',
      });
      await h.launcher.launch(h.request());
      const second = (await h.rows()).find((row) => row.kind === 'call' && row.id !== first.id);
      expect(second).toMatchObject({ previousId: first.id, resumed: 1 });
      expect(second?.chatIdleMin).toBeCloseTo(30);
    });
  });

  it('keeps what the result charges beyond the requests that carry a price', async () => {
    const unpriced = streams([modelRequest('m1', { usd: 0, price: null })], ended({ usd: 0.5 }));
    await withHarness([unpriced], async ({ launcher, request, rows }) => {
      await launcher.launch(request());
      const [row] = await rows();
      expect(row.ownUsd).toBeCloseTo(0.5, 9);
      expect(row.lastPromptTokens).toBe(110);
    });
  });

  it("keeps the run's spend once when two launches of one owner overlap, and leaves the run copy alone", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let started!: () => void;
    const streaming = new Promise<void>((resolve) => (started = resolve));
    const first: Behavior = async (input) => {
      input.onRequest?.(modelRequest('a1', { usd: 1 }));
      started();
      await gate;
      return ended({ usd: 1 });
    };
    const second = streams([modelRequest('b1', { usd: 2 })], ended({ usd: 2, chatId: 'chat-2' }));
    await withHarness([first, second], async ({ launcher, request, run, db, inputs }) => {
      const owner = { id: run.id, agentCalls: 0, spentUsd: 0, activeAttempt: 'attempt-1' };
      const one = launcher.launch(request({ run: owner, step: 'code-review-quality' }));
      await streaming;
      await launcher.launch(request({ run: owner, step: 'code-review-security' }));
      release();
      await one;
      expect(owner.spentUsd).toBe(0);
      expect(inputs.map((input) => input.spentUsd)).toEqual([0, 1]);
      expect((await db.app.get(RunRepository).findRun('run-1'))?.spentUsd).toBeCloseTo(3, 9);
    });
  });

  it('keeps the streamed requests of a call that dies before the final line, and ends it failed', async () => {
    const dying: Behavior = (input) => {
      input.onRequest?.(modelRequest('m1', { usd: 0.2 }));
      return Promise.reject(new RangeError('the process vanished'));
    };
    await withHarness([dying], async ({ launcher, request, rows }) => {
      await expect(launcher.launch(request())).rejects.toThrow('the process vanished');
      const [row] = await rows();
      expect(row).toMatchObject({
        endKind: 'failed',
        errorClass: 'RangeError',
        errorText: 'the process vanished',
        ownUsd: 0.2,
      });
    });
  });

  it('records the error class and text of a call that exited badly, with its exit code and kill reason', async () => {
    await withHarness([streams([], ended({ exitCode: 2 })), streams([], ended({ killReason: 'idle' }))], async (h) => {
      await h.launcher.launch(h.request());
      await h.launcher.launch(h.request({ resume: false }));
      const [exit, idle] = await h.rows();
      expect(exit).toMatchObject({ endKind: 'failed', errorClass: 'exit', exitCode: 2 });
      expect(exit.errorText).toContain('code 2');
      expect(idle).toMatchObject({ endKind: 'timed-out', killReason: 'idle', errorClass: 'killed' });
    });
  });

  it('ends the first row on its limit and links the failover row of the next runtime to it', async () => {
    const limit = { window: 'five-hour', resetsAt: '2026-01-01T05:00:00.000Z' };
    const limited = streams([modelRequest('m1', { usd: 0.1 })], ended({ limit, chatId: null, exitCode: 1 }));
    const next = streams([modelRequest('m2', { model: 'codex-model' })], ended({ chatId: 'chat-2' }));
    const failover = {
      start: async (request: AgentLaunchRequest) => request,
      limited: async (request: AgentLaunchRequest) => ({
        ...request,
        runtime: 'codex',
        model: 'codex-model',
        resume: false,
      }),
    };
    await withHarness(
      [limited, next],
      async ({ launcher, request, rows }) => {
        const launched = await launcher.launch(request({ failover: true }));
        const [first, second] = await rows();
        expect(first).toMatchObject({
          runtime: 'claude',
          endKind: 'limit',
          limitWindow: 'five-hour',
          limitResetsAt: '2026-01-01T05:00:00.000Z',
          ownUsd: 0.1,
        });
        expect(second).toMatchObject({
          runtime: 'codex',
          model: 'codex-model',
          startReason: 'failover',
          replacesId: first.id,
          chatId: 'chat-2',
          resumed: 0,
          endKind: 'done',
        });
        expect(launched.callIds).toEqual([first.id, second.id]);
      },
      failover,
    );
  });

  it('ends a call on the model host outage and a call a person stopped', async () => {
    const outage = ended({ outage: { host: 'api.example', detail: 'unreachable' } });
    await withHarness([streams([], outage)], async ({ launcher, request, rows }) => {
      await expect(launcher.launch(request())).rejects.toThrow();
      expect((await rows())[0]).toMatchObject({ endKind: 'outage', errorText: 'api.example: unreachable' });
    });
    const halting: Behavior = (input) => {
      stopper.halt(input.runKey);
      return ended();
    };
    let stopper!: RunStop;
    await withHarness([halting], async ({ launcher, request, rows, runStop }) => {
      stopper = runStop;
      await launcher.launch(request());
      expect((await rows())[0]).toMatchObject({ endKind: 'stopped', stopReason: 'person-stopped' });
    });
  });

  it('writes a refused row with the reason the door gave', async () => {
    await withHarness([], async ({ launcher, request, rows }) => {
      await launcher.refused(request(), 'run-1 is over the spend limit. plan was not started');
      const [row] = await rows();
      expect(row).toMatchObject({
        endKind: 'refused',
        refusedReason: 'run-1 is over the spend limit. plan was not started',
        runKey: 'run-1',
        ownUsd: 0,
        runtime: 'claude',
      });
    });
  });

  it('ends the open rows of a scope with their cost, and leaves other scopes alone', async () => {
    await withHarness([], async ({ launcher, request, calls, rows, recorder }) => {
      const open = await recorder.begin(request(), { chatId: null });
      // The request is written through the log and awaited, so the row holds its cost before the scope is closed.
      await calls.addRequest(open.id, {
        model: 'm1',
        input: 0,
        cacheRead: 0,
        cacheWrite: 0,
        output: 0,
        usd: 0.25,
        price: {},
      });
      await calls.open({
        kind: 'call',
        startedAt: AT,
        attemptId: 'other',
        resumed: false,
        runtime: 'claude',
        model: 'opus',
        requestText: '',
      });
      await launcher.closeLeftOpen({ attemptId: 'attempt-1' });
      const [dead, other] = await rows();
      expect(dead).toMatchObject({ endKind: 'failed', errorText: 'process died', ownUsd: 0.25 });
      expect(other.endKind).toBe('running');
    });
  });

  describe('the ties of a call', () => {
    const general = [{ task: 'first', general: true }];
    /** The ties of a turn: the general tie before its result, the task its first item names after. */
    const ties = async (value: unknown) =>
      value === undefined ? general : [{ task: (value as { items: string[] }).items[0], general: false }];
    const tiesOf = async (rows: () => Promise<AgentExchangeEntity[]>) =>
      (await rows()).map((row) => JSON.parse(row.ties ?? '[]') as unknown);

    it('are on the row from its open, before the call has run', async () => {
      let seen: unknown;
      const watching: Behavior = async () => {
        seen = await tiesOf(rows);
        return ended();
      };
      let rows!: () => Promise<AgentExchangeEntity[]>;
      await withHarness([watching], async (h) => {
        rows = h.rows;
        await h.launcher.launch(h.request({ call: { ties } }));
      });
      expect(seen).toEqual([general]);
    });

    it.each([
      ['dies', () => Promise.reject(new RangeError('the process vanished'))],
      ['hits a limit', () => ended({ limit: { window: 'five-hour' }, chatId: null, exitCode: 1 })],
      ['fails', () => ended({ exitCode: 2 })],
      ['times out', () => ended({ killReason: 'idle' })],
    ])('stay on the row of a call that %s', async (_name, behavior) => {
      await withHarness([behavior], async ({ launcher, request, rows }) => {
        await launcher.launch(request({ call: { ties } })).catch(() => undefined);
        expect(await tiesOf(rows)).toEqual([general]);
      });
    });

    it('are replaced by the tasks a valid result names, on the call and on each follow-up', async () => {
      const wrong = streams([modelRequest('m1')], ended({ responseText: 'no block' }));
      const fixed = streams([modelRequest('m2')], ended({ responseText: resultAnswer('ok', { items: ['a'] }) }));
      await withHarness([wrong, fixed], async ({ launcher, request, rows }) => {
        await launcher.launch(request({ result: definition, call: { ties } }));
        expect(await tiesOf(rows)).toEqual([[{ task: 'a', general: false }], [{ task: 'a', general: false }]]);
      });
    });

    it('stay general when the result is refused for good', async () => {
      const wrong = streams([], ended({ responseText: 'no block' }));
      await withHarness([wrong, wrong, wrong], async ({ launcher, request, rows }) => {
        await launcher.launch(request({ result: definition, call: { ties } })).catch(() => undefined);
        expect(new Set((await tiesOf(rows)).map((row) => JSON.stringify(row)))).toEqual(
          new Set([JSON.stringify(general)]),
        );
      });
    });
  });
});

describe('the final usage of the CLI in the log', () => {
  /** A fake agent that runs one real AttemptMeter for each launch of the call, over the lines of that launch. */
  const launches =
    (...streamed: string[][]): Behavior =>
    (input) => {
      const runtime = runtimeFor(input.runtime);
      const total = { tokensIn: 0, tokensOut: 0, usd: 0 };
      streamed.forEach((lines, index) => {
        const meter = new AttemptMeter(
          {
            model: input.model,
            prices: FINAL_USAGE_PRICES,
            prior: NO_USAGE,
            finalUsage: (line) => runtime.finalUsage(line),
            idPrefix: `launch-${input.agentCalls + index}:`,
          },
          input.onRequest,
          input.onFinal,
        );
        for (const line of lines) {
          const piece = meter.ingest(line);
          if (piece) {
            meter.count(piece);
          }
        }
        const { tokensIn, tokensOut, usd } = meter.billed();
        total.tokensIn += tokensIn;
        total.tokensOut += tokensOut;
        total.usd += usd;
      });
      return ended(total);
    };
  const recorded = (lines: string[]): Behavior => launches(lines);
  const sumsOf = (row: AgentExchangeEntity): unknown => ({
    input: row.inputTokens,
    cacheRead: row.cacheReadTokens,
    cacheWrite: row.cacheWriteTokens,
    output: row.outputTokens,
    usd: row.ownUsd,
    usageFrom: row.usageFrom,
  });

  it('takes the difference off the row when the final usage is below the lines, field by field', async () => {
    const streamsFinal: Behavior = (input) => {
      input.onRequest?.(modelRequest('m1', { input: 10, cacheRead: 100, output: 5, usd: 0.01 }));
      input.onFinal?.([modelRequest('final:opus', { input: 5, cacheRead: 100, output: 10, usd: 0.01 })]);
      return ended();
    };
    await withHarness([streamsFinal], async ({ launcher, request, rows }) => {
      await launcher.launch(request());
      const [row] = await rows();
      expect(sumsOf(row)).toMatchObject({ input: 5, cacheRead: 100, output: 10, usageFrom: 'final' });
    });
  });

  it("makes the rows add up to the CLI's final usage of each model, the helper's on its own row", async () => {
    await withHarness([recorded(FINAL_USAGE_LINES)], async ({ launcher, request, rows }) => {
      const launched = await launcher.launch(request({ model: FINAL_USAGE_MODEL }));
      const [launch, helper] = await rows();
      expect(sumsOf(launch)).toEqual({
        input: 6,
        cacheRead: 40_000,
        cacheWrite: 3000,
        output: 16_732,
        usd: expect.closeTo(0.363664, 9),
        usageFrom: 'final',
      });
      expect(sumsOf(helper)).toEqual({
        input: 10,
        cacheRead: 5000,
        cacheWrite: 800,
        output: 1407,
        usd: expect.closeTo(0.008545, 9),
        usageFrom: 'final',
      });
      expect(helper).toMatchObject({ kind: 'helper', model: 'claude-haiku-5-5' });
      expect(launch.ownUsd + helper.ownUsd).toBeCloseTo(launched.usd, 9);
    });
  });

  it('keeps the line figures of a stream cut before its result, and says so', async () => {
    await withHarness([recorded(FINAL_USAGE_LINES.slice(0, -1))], async ({ launcher, request, rows }) => {
      await launcher.launch(request({ model: FINAL_USAGE_MODEL }));
      const [launch, helper] = await rows();
      expect([launch.outputTokens, launch.usageFrom]).toEqual([1110, 'lines']);
      expect([helper.outputTokens, helper.usageFrom]).toEqual([13, 'lines']);
    });
  });

  it('stores the turn.completed usage of a Codex stream as its rows, as it does without a final usage', async () => {
    const turn = JSON.stringify({
      type: 'turn.completed',
      usage: { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 10 },
    });
    await withHarness([recorded([turn, turn])], async ({ launcher, request, rows }) => {
      await launcher.launch(request({ runtime: 'codex', model: 'claude-opus-5-5' }));
      const [row] = await rows();
      expect([row.inputTokens, row.cacheReadTokens, row.outputTokens]).toEqual([400, 1600, 20]);
      expect(await rows()).toHaveLength(1);
    });
  });

  it("keeps each launch's final usage when one call runs several launches", async () => {
    const second = FINAL_USAGE_LINES.map((line) => line.replaceAll('msg_', 'msg_b_'));
    await withHarness([launches(FINAL_USAGE_LINES, second)], async ({ launcher, request, rows }) => {
      const launched = await launcher.launch(request({ model: FINAL_USAGE_MODEL }));
      const [launch, helper] = await rows();
      expect(sumsOf(launch)).toMatchObject({ input: 12, output: 2 * 16_732, usageFrom: 'final' });
      expect(sumsOf(helper)).toMatchObject({ input: 20, output: 2 * 1407, usageFrom: 'final' });
      expect(launch.ownUsd + helper.ownUsd).toBeCloseTo(launched.usd, 9);
    });
  });

  it('adds the second final usage of one launch to the first, not on top of it twice', async () => {
    const twice: Behavior = (input) => {
      input.onRequest?.(modelRequest('m1', { output: 5 }));
      input.onFinal?.([modelRequest('final:opus', { output: 10, usd: 0.02 })]);
      input.onFinal?.([modelRequest('final:opus', { output: 14, usd: 0.03 })]);
      return ended({ usd: 0.03 });
    };
    await withHarness([twice], async ({ launcher, request, rows }) => {
      await launcher.launch(request());
      const [row] = await rows();
      expect(sumsOf(row)).toMatchObject({ output: 14, usageFrom: 'final' });
      expect(row.ownUsd).toBeCloseTo(0.03, 9);
    });
  });

  it('keeps the turns of every launch of a Codex call', async () => {
    const turn = JSON.stringify({
      type: 'turn.completed',
      usage: { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 10 },
    });
    await withHarness([launches([turn], [turn])], async ({ launcher, request, rows }) => {
      await launcher.launch(request({ runtime: 'codex', model: FINAL_USAGE_MODEL }));
      const [row] = await rows();
      expect([row.inputTokens, row.cacheReadTokens, row.outputTokens]).toEqual([400, 1600, 20]);
    });
  });

  describe('a stream nobody read, counted once more at its final usage', () => {
    const dying =
      (output: number): Behavior =>
      (input) => {
        const lines = FINAL_USAGE_LINES.slice(0, -1).map((line) =>
          line.replace(/"output_tokens":\d+\}/, `"output_tokens":${output}}`),
        );
        for (const line of lines) {
          const raw = readStreamLine(line)?.request;
          const priced = raw ? new RequestLedger(FINAL_USAGE_PRICES, input.model).add(raw) : null;
          if (priced) {
            input.onRequest?.(priced);
          }
        }
        return Promise.reject(new RangeError('the process vanished'));
      };
    const recount = async (h: Harness): Promise<AgentExchangeEntity[]> => {
      await h.launcher.launch(h.request({ model: FINAL_USAGE_MODEL })).catch(() => undefined);
      const streamed = requestsOfStream(FINAL_USAGE_LINES.join('\n'), FINAL_USAGE_PRICES, FINAL_USAGE_MODEL, 'claude');
      expect(streamed.final).toBe(true);
      const subject = { key: 'run-1', step: 'implement', run: { activeAttempt: 'attempt-1' } };
      const agent = { runtime: 'claude' as const, model: FINAL_USAGE_MODEL, effort: undefined };
      await h.launcher.countStream(subject, agent, streamed.requests, streamed.final);
      return h.rows();
    };

    it("brings each row to the CLI's figures for its model and marks both final", async () => {
      await withHarness([dying(3)], async (h) => {
        const [launch, helper] = await recount(h);
        expect(sumsOf(launch)).toMatchObject({ output: 16_732, usageFrom: 'final' });
        expect(sumsOf(helper)).toMatchObject({ output: 1407, usageFrom: 'final' });
      });
    });

    it('marks the rows final when they already hold the final figures and nothing is owed', async () => {
      const held = requestsOfStream(FINAL_USAGE_LINES.join('\n'), FINAL_USAGE_PRICES, FINAL_USAGE_MODEL, 'claude');
      const counted: Behavior = (input) => {
        held.requests.forEach((request) => input.onRequest?.(request));
        return Promise.reject(new RangeError('the process vanished'));
      };
      await withHarness([counted], async (h) => {
        await h.launcher.launch(h.request({ model: FINAL_USAGE_MODEL })).catch(() => undefined);
        expect((await h.rows()).map((row) => row.usageFrom)).toEqual(['lines']);
        const subject = { key: 'run-1', step: 'implement', run: { activeAttempt: 'attempt-1' } };
        const agent = { runtime: 'claude' as const, model: FINAL_USAGE_MODEL, effort: undefined };
        await h.launcher.countStream(subject, agent, held.requests, held.final);
        const [row] = await h.rows();
        expect(sumsOf(row)).toMatchObject({ output: 16_732 + 1407, usageFrom: 'final' });
      });
    });

    it('takes a row down to the final usage when its lines counted more', async () => {
      await withHarness([dying(99_999)], async (h) => {
        const [launch, helper] = await recount(h);
        expect(launch.outputTokens).toBe(16_732);
        expect(helper.outputTokens).toBe(1407);
        expect(launch.usageFrom).toBe('final');
      });
    });
  });
});
