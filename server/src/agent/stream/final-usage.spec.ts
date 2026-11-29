import {
  FINAL_USAGE_LINES as RECORDED,
  FINAL_USAGE_MODEL,
  FINAL_USAGE_PRICES as prices,
  FINAL_USAGE_RESULT as RESULT,
} from '../../testing/final-usage-stream.spec-helpers';
import { runtimeFor } from '../../integrations/agent-runtime/agent-runtime.registry';
import type { FinalUsage } from '../../integrations/agent-runtime/runtime-usage';
import { FinalTally, priceFinal } from './final-usage';
import { type PricedRequest, RequestLedger } from './request-usage';
import { NO_USAGE } from './since-recorded';
import { readStreamLine } from './stream';

const claude = runtimeFor('claude');

function finalOf(line: string): FinalUsage {
  const final = claude.finalUsage(line);
  if (!final) {
    throw new Error('no final usage');
  }
  return final;
}

/** The recorded stream's lines fed to a tally the way the meter does it. */
function tallyOf(lines: string[]): FinalTally {
  const ledger = new RequestLedger(prices, FINAL_USAGE_MODEL);
  const tally = new FinalTally();
  for (const line of lines) {
    const raw = readStreamLine(line)?.request;
    const request = raw ? ledger.add(raw) : null;
    if (request) {
      tally.line(request);
    }
    const final = claude.finalUsage(line);
    if (final) {
      tally.final(priceFinal(final, prices, FINAL_USAGE_MODEL, '', NO_USAGE));
    }
  }
  return tally;
}

/** The output of the requests, summed per model. */
function outputOf(requests: PricedRequest[]): Record<string, number> {
  const sums: Record<string, number> = {};
  for (const request of requests) {
    sums[request.model] = (sums[request.model] ?? 0) + request.output;
  }
  return sums;
}

const LINES = RECORDED.filter((line) => line.includes('"type":"assistant"'));

describe('priceFinal', () => {
  it('prices the recorded entries at the price table to the cost the CLI reports for them', () => {
    const final = finalOf(RESULT);
    const unreported = { ...final, models: final.models.map((entry) => ({ ...entry, reportedUsd: null })) };
    const priced = priceFinal(unreported, prices, FINAL_USAGE_MODEL, '', NO_USAGE);
    expect(priced.map((request) => request.usd)).toEqual([
      expect.closeTo(final.models[0]?.reportedUsd ?? -1, 9),
      expect.closeTo(final.models[1]?.reportedUsd ?? -1, 9),
    ]);
    expect(priced.map((request) => request.messageId)).toEqual(['final:claude-opus-5-5', 'final:claude-haiku-5-5']);
  });

  it('takes the cost the CLI reports in place of the price table', () => {
    const final = finalOf(RESULT);
    const dearer = { ...final, models: final.models.map((entry) => ({ ...entry, reportedUsd: 7 })) };
    expect(priceFinal(dearer, prices, FINAL_USAGE_MODEL, '', NO_USAGE).map((request) => request.usd)).toEqual([7, 7]);
  });

  it('prices an entry that has no cost and no price row as the launch model', () => {
    const final = finalOf(RESULT);
    const unreported = { ...final, models: final.models.map((entry) => ({ ...entry, reportedUsd: null })) };
    const only = { 'claude-opus-5-5': prices['claude-opus-5-5'] };
    const [, haiku] = priceFinal(unreported, only, FINAL_USAGE_MODEL, '', NO_USAGE);
    expect(haiku?.usd).toBeCloseTo((10 * 4 + 5000 * 0.2 + 800 * 5 + 1407 * 20) / 1e6, 9);
  });

  it('names the launch model for an entry with no model, and takes a session total against the chat before it', () => {
    const final: FinalUsage = {
      ofSession: true,
      models: [
        { model: null, input: 30, cacheRead: 60, cacheWrite: 0, cacheWriteSplit: null, output: 50, reportedUsd: 4 },
      ],
    };
    const [part] = priceFinal(final, {}, 'cursor-model', 'launch-1:', { usd: 1, tokensIn: 40, tokensOut: 20 });
    expect(part).toMatchObject({
      messageId: 'launch-1:final:cursor-model',
      model: 'cursor-model',
      input: 17,
      cacheRead: 33,
      output: 30,
      usd: 3,
    });
  });
});

describe('FinalTally', () => {
  it('replaces the under-reported output of the lines with the final of each model, the helper counted once', () => {
    const lines = tallyOf(LINES);
    expect(outputOf(lines.requests())).toEqual({ 'claude-opus-5-5': 1110, 'claude-haiku-5-5': 13 });
    expect(lines.hasFinal()).toBe(false);

    const tally = tallyOf(RECORDED);
    expect(tally.hasFinal()).toBe(true);
    expect(outputOf(tally.requests())).toEqual({ 'claude-opus-5-5': 16732, 'claude-haiku-5-5': 1407 });
    expect(tally.requests()).toHaveLength(2);
  });

  it('keeps the line figures of a stream cut before its result', () => {
    const tally = tallyOf(RECORDED.slice(0, -1));
    expect(tally.hasFinal()).toBe(false);
    expect(tally.requests().map((request) => request.messageId)).toEqual(['msg_opus_1', 'msg_haiku_1']);
  });

  it('counts a line that comes after the final on top of it, and sums the finals of one model', () => {
    const later = LINES[0]?.replace('msg_opus_1', 'msg_opus_2') ?? '';
    const tally = tallyOf([...RECORDED, later, RESULT]);
    expect(outputOf(tally.finalRequests())).toEqual({ 'claude-opus-5-5': 2 * 16732, 'claude-haiku-5-5': 2 * 1407 });
    expect(tally.requests()).toHaveLength(2);

    const open = tallyOf([...RECORDED, later]);
    expect(outputOf(open.requests())).toEqual({ 'claude-opus-5-5': 16732 + 3, 'claude-haiku-5-5': 1407 });
  });
});
