import type { ExchangeLog } from '../../../history/agent-calls/agent-call';
import type { AgentExchangeEntity, ResourceSampleEntity } from '../../../history/entities';
import { exchangesOf, launchesOf, samplesOf } from './visit-parts';

let nextId = 0;

/** A row of the call log as the run page reads it: linked to visit 1, one call of a launch. */
function row(fields: Partial<AgentExchangeEntity>): AgentExchangeEntity {
  nextId += 1;
  return {
    id: nextId,
    stepStatId: 1,
    kind: 'call',
    model: 'm',
    durationMs: 10,
    startReason: null,
    previousId: null,
    ...fields,
  } as AgentExchangeEntity;
}

/** The log of these rows, where every row has a stored text but the ones named in `bare`. */
function log(rows: AgentExchangeEntity[], bare: AgentExchangeEntity[] = []): ExchangeLog {
  return { rows, withText: new Set(rows.filter((item) => !bare.includes(item)).map((item) => item.id)) };
}

/** The cost row the log migration made for an old visit: no chat, no start reason, no counted request. */
const BACKFILLED = { chatId: null, startReason: null, usage: null, prices: null };

describe('exchangesOf', () => {
  it('shows one exchange per launch, by its first call: follow-ups join it and add their time', () => {
    const first = row({});
    const followUp = row({ startReason: 'follow-up', previousId: first.id });
    const last = row({ startReason: 'follow-up', previousId: followUp.id, durationMs: 5 });
    const next = row({});

    expect(exchangesOf(log([first, followUp, last, next]), 1)).toEqual([
      { id: first.id, model: 'm', durationMs: 25 },
      { id: next.id, model: 'm', durationMs: 10 },
    ]);
  });

  it('leaves out helper, ping and ping-stop rows', () => {
    const call = row({});
    const rows = [
      call,
      row({ kind: 'helper' }),
      row({ kind: 'ping', stepStatId: 1 }),
      row({ kind: 'ping-stop', stepStatId: 1 }),
    ];

    expect(exchangesOf(log(rows), 1).map((exchange) => exchange.id)).toEqual([call.id]);
  });

  it('leaves out the cost row the log migration made for an old visit', () => {
    const backfilled = row(BACKFILLED);

    expect(exchangesOf(log([backfilled], [backfilled]), 1)).toEqual([]);
  });

  it('still shows a call whose texts were removed, so the visit keeps its launches', () => {
    const call = row({ chatId: 'c1', startReason: 'first', usage: '[]' });

    expect(exchangesOf(log([call], [call]), 1).map((exchange) => exchange.id)).toEqual([call.id]);
  });

  it('shows each launch of a failover on its own, and only the rows of the visit', () => {
    const limited = row({});
    const moved = row({ startReason: 'failover', previousId: limited.id });
    const elsewhere = row({ stepStatId: 2 });

    expect(exchangesOf(log([limited, moved, elsewhere]), 1).map((exchange) => exchange.id)).toEqual([
      limited.id,
      moved.id,
    ]);
  });

  it('carries no text of a call', () => {
    expect(JSON.stringify(exchangesOf(log([row({})]), 1))).toBe(
      JSON.stringify([{ id: nextId, model: 'm', durationMs: 10 }]),
    );
  });
});

describe('launchesOf', () => {
  it('names the first and the last call of a launch with two follow-ups', () => {
    const first = row({});
    const followUp = row({ startReason: 'follow-up', previousId: first.id });
    const last = row({ startReason: 'follow-up', previousId: followUp.id });

    expect(launchesOf(log([first, followUp, last]), 1)).toEqual([
      { firstId: first.id, lastId: last.id, model: 'm', durationMs: 30 },
    ]);
  });
});

describe('samplesOf', () => {
  const sample = (stepStatId: number, source: string | null): ResourceSampleEntity =>
    ({
      stepStatId,
      sampledAt: '2026-01-01T00:00:00.000Z',
      cpuPercent: 5,
      rssBytes: 10,
      source,
    }) as ResourceSampleEntity;

  it('gives the samples of one visit, a sample with no source as the agent’s, and leaves the renderer’s out', () => {
    const samples = [
      sample(1, 'agent'),
      sample(1, '0'),
      sample(1, null),
      sample(1, 'renderer:0'),
      sample(2, 'renderer:1'),
      sample(2, '3'),
    ];
    expect(samplesOf(samples, 1).map((item) => item.source)).toEqual(['agent', '0', 'agent']);
    expect(samplesOf(samples, 2).map((item) => item.source)).toEqual(['3']);
  });
});
