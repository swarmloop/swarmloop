import { type PricedRequest, RequestLedger } from './request-usage';
import { runtimeFor } from '../../integrations/agent-runtime/agent-runtime.registry';

const claude = runtimeFor('claude');

const prices = {
  opus: { inputPerMillion: 10, outputPerMillion: 20, cacheReadPerMillion: 1, cacheWritePerMillion: 5 },
  sonnet: { inputPerMillion: 2, outputPerMillion: 4, cacheReadPerMillion: 0.2, cacheWritePerMillion: 1 },
};

function assistant(
  id: string,
  model: string,
  usage: { input?: number; read?: number; write?: number; output?: number },
  parent: string | null = null,
): string {
  return JSON.stringify({
    type: 'assistant',
    parent_tool_use_id: parent,
    message: {
      id,
      model,
      usage: {
        input_tokens: usage.input ?? 0,
        cache_read_input_tokens: usage.read ?? 0,
        cache_creation_input_tokens: usage.write ?? 0,
        output_tokens: usage.output ?? 0,
      },
    },
  });
}

/** The ledger after the lines, and each request it priced on the way. */
function takenFrom(...lines: string[]): { ledger: RequestLedger; priced: PricedRequest[] } {
  return takenWith(claude, lines);
}

function takenWith(
  runtime: ReturnType<typeof runtimeFor>,
  lines: string[],
): { ledger: RequestLedger; priced: PricedRequest[] } {
  const ledger = new RequestLedger(prices, 'opus');
  const priced: PricedRequest[] = [];
  for (const line of lines) {
    const request = runtime.readStreamLine(line)?.request;
    const taken = request ? ledger.add(request) : null;
    if (taken) {
      priced.push(taken);
    }
  }
  return { ledger, priced };
}

function ledgerOf(...lines: string[]): RequestLedger {
  return takenFrom(...lines).ledger;
}

describe('RequestLedger', () => {
  it('counts an assistant message once by its id and keeps its latest usage', () => {
    const ledger = ledgerOf(
      assistant('m1', 'opus', { input: 100, output: 1 }),
      assistant('m1', 'opus', { input: 100, output: 50 }),
    );
    expect(ledger.size).toBe(1);
    expect(ledger.totals()).toEqual({ tokensIn: 100, tokensOut: 50, usd: (100 * 10 + 50 * 20) / 1e6 });
  });

  it('reports a request again only when its id is new or its usage changed', () => {
    const ledger = new RequestLedger(prices, 'opus');
    const raw = claude.readStreamLine(assistant('m1', 'opus', { output: 5 }))?.request;
    if (!raw) {
      throw new Error('expected a request');
    }
    expect(ledger.add(raw)).not.toBeNull();
    expect(ledger.add(raw)).toBeNull();
    expect(ledger.add({ ...raw, output: 6 })?.output).toBe(6);
  });

  it('prices each request at its own model, and an unknown model as the launch model', () => {
    const { priced } = takenFrom(
      assistant('m1', 'opus', { input: 1000, read: 2000, write: 3000, output: 100 }),
      assistant('m2', 'sonnet', { input: 1000, output: 100 }),
      assistant('m3', 'mystery', { input: 1000 }),
    );
    const usd = Object.fromEntries(priced.map((request) => [request.model, request.usd]));
    expect(usd.opus).toBeCloseTo((1000 * 10 + 2000 * 1 + 3000 * 5 + 100 * 20) / 1e6);
    expect(usd.sonnet).toBeCloseTo((1000 * 2 + 100 * 4) / 1e6);
    expect(usd.mystery).toBeCloseTo((1000 * 10) / 1e6);
    expect(priced.map((request) => request.price)).toEqual([prices.opus, prices.sonnet, prices.opus]);
  });

  it('keeps a helper apart by parent_tool_use_id', () => {
    const { ledger, priced } = takenFrom(
      assistant('m1', 'opus', { input: 100 }),
      assistant('h1', 'sonnet', { input: 1000 }, 'tool-a'),
      assistant('h2', 'sonnet', { input: 500 }, 'tool-a'),
      assistant('h3', 'sonnet', { input: 200 }, 'tool-b'),
    );
    expect(priced.map((request) => [request.messageId, request.parentToolUseId])).toEqual([
      ['m1', null],
      ['h1', 'tool-a'],
      ['h2', 'tool-a'],
      ['h3', 'tool-b'],
    ]);
    expect(ledger.totals().usd).toBeCloseTo((100 * 10 + 1700 * 2) / 1e6);
  });

  it('prices cache reads at the read rate and each write part at its own cache length rate', () => {
    const split = {
      opus: { ...prices.opus, cacheWrite5mPerMillion: 2, cacheWrite1hPerMillion: 7 },
    };
    const ledger = new RequestLedger(split, 'opus');
    const line = JSON.stringify({
      type: 'assistant',
      message: {
        id: 'm1',
        model: 'opus',
        usage: {
          cache_read_input_tokens: 2000,
          cache_creation_input_tokens: 3000,
          cache_creation: { ephemeral_5m_input_tokens: 1000, ephemeral_1h_input_tokens: 2000 },
        },
      },
    });
    const taken = ledger.add(claude.readStreamLine(line)!.request!);
    expect(taken?.cacheWrite).toBe(3000);
    expect(taken?.usd).toBeCloseTo((2000 * 1 + 1000 * 2 + 2000 * 7) / 1e6);
  });

  it('prices the writes of a message without a cache split at the plain write rate', () => {
    const { priced } = takenFrom(assistant('m1', 'opus', { read: 2000, write: 3000 }));
    expect(priced[0]?.usd).toBeCloseTo((2000 * 1 + 3000 * 5) / 1e6);
  });

  it('reads a Codex turn as one request of the launch model, without its cached tokens in the input', () => {
    const turn = JSON.stringify({
      type: 'turn.completed',
      usage: { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 10 },
    });
    const { ledger, priced } = takenWith(runtimeFor('codex'), [turn, turn]);
    expect(ledger.size).toBe(2);
    expect(priced).toEqual([
      expect.objectContaining({ model: 'opus', input: 200, cacheRead: 800, cacheWrite: 0, output: 10 }),
      expect.objectContaining({ model: 'opus', input: 200, cacheRead: 800, cacheWrite: 0, output: 10 }),
    ]);
  });

  it('keeps its requests when the stream is cut before the result line', () => {
    const ledger = ledgerOf(assistant('m1', 'opus', { input: 10 }), '{"type":"assistant","message":{"id":"m2","usa');
    expect(ledger.size).toBe(1);
  });

  it('ignores a line with no request usage', () => {
    expect(
      ledgerOf('{"type":"result","usage":{"input_tokens":5}}', '{"type":"assistant","message":{"id":"m"}}').size,
    ).toBe(0);
  });
});
