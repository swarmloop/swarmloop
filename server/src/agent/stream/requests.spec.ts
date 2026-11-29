import {
  FINAL_USAGE_LINES,
  FINAL_USAGE_MODEL,
  FINAL_USAGE_PRICES,
} from '../../testing/final-usage-stream.spec-helpers';
import { withLaunchMarker } from './launch-marker';
import { requestsOfStream } from './requests';

function outputs(raw: string): Record<string, number> {
  const sums: Record<string, number> = {};
  for (const request of requestsOfStream(raw, FINAL_USAGE_PRICES, FINAL_USAGE_MODEL, 'claude').requests) {
    sums[request.model] = (sums[request.model] ?? 0) + request.output;
  }
  return sums;
}

describe('requestsOfStream', () => {
  it("gives the result line's final usage per model for a stream that holds it", () => {
    const raw = FINAL_USAGE_LINES.join('\n');
    expect(requestsOfStream(raw, FINAL_USAGE_PRICES, FINAL_USAGE_MODEL, 'claude').final).toBe(true);
    expect(outputs(raw)).toEqual({ [FINAL_USAGE_MODEL]: 16_732, 'claude-haiku-5-5': 1407 });
  });

  it('gives the latest line request of each message id for a stream cut before its result', () => {
    const raw = FINAL_USAGE_LINES.slice(0, -1).join('\n');
    expect(requestsOfStream(raw, FINAL_USAGE_PRICES, FINAL_USAGE_MODEL, 'claude').final).toBe(false);
    expect(outputs(raw)).toEqual({ [FINAL_USAGE_MODEL]: 1110, 'claude-haiku-5-5': 13 });
  });

  it('replaces only the lines of the launch that reported the final usage', () => {
    const killed = FINAL_USAGE_LINES.slice(0, -1);
    const continued = FINAL_USAGE_LINES.map((line) => line.replaceAll('msg_', 'msg_b_'));
    const raw = ['process started', ...killed, 'process killed: time', 'process started', ...continued].join('\n');
    const streamed = requestsOfStream(raw, FINAL_USAGE_PRICES, FINAL_USAGE_MODEL, 'claude');
    expect(streamed.final).toBe(true);
    expect(outputs(raw)).toEqual({ [FINAL_USAGE_MODEL]: 1110 + 16_732, 'claude-haiku-5-5': 13 + 1407 });
  });

  it('splits launches where the launch writes its marker', () => {
    const killed = FINAL_USAGE_LINES.slice(0, -1);
    const continued = FINAL_USAGE_LINES.map((line) => line.replaceAll('msg_', 'msg_b_'));
    const first = withLaunchMarker('') + [...killed, 'process killed: time'].join('\n');
    const raw = withLaunchMarker(first) + continued.join('\n');
    expect(requestsOfStream(raw, FINAL_USAGE_PRICES, FINAL_USAGE_MODEL, 'claude').final).toBe(true);
    expect(outputs(raw)).toEqual({ [FINAL_USAGE_MODEL]: 1110 + 16_732, 'claude-haiku-5-5': 13 + 1407 });
  });

  it('leaves out a final usage that covers the whole chat, whose earlier totals are not known here', () => {
    const result = JSON.stringify({ type: 'result', total_cost_usd: 2, usage: { inputTokens: 10, outputTokens: 5 } });
    const counted = requestsOfStream(result, FINAL_USAGE_PRICES, FINAL_USAGE_MODEL, 'cursor');
    expect(counted).toEqual({ requests: [], final: false });
  });
});
