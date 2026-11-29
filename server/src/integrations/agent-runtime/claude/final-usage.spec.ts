import { readFileSync } from 'fs';
import { join } from 'path';
import { claudeFinalUsage } from './final-usage';

const RECORDED = readFileSync(join(__dirname, 'final-usage.recorded.jsonl'), 'utf8').trim().split('\n');
const RESULT = RECORDED.find((line) => line.includes('"type":"result"')) ?? '';

describe('claudeFinalUsage', () => {
  it('reads the usage of each model of the recorded result line, with the cache split and the CLI cost', () => {
    expect(claudeFinalUsage(RESULT)).toEqual({
      ofSession: false,
      models: [
        {
          model: 'claude-opus-5-5',
          input: 6,
          cacheRead: 40000,
          cacheWrite: 3000,
          cacheWriteSplit: { fiveMinute: 1000, oneHour: 2000 },
          output: 16732,
          reportedUsd: 0.363664,
        },
        {
          model: 'claude-haiku-5-5',
          input: 10,
          cacheRead: 5000,
          cacheWrite: 800,
          cacheWriteSplit: { fiveMinute: 800, oneHour: 0 },
          output: 1407,
          reportedUsd: 0.008545,
        },
      ],
    });
  });

  it('reports no final usage for the lines before the result', () => {
    expect(RECORDED.filter((line) => line !== RESULT).map(claudeFinalUsage)).toEqual([null, null, null, null]);
  });

  it('reads an entry without the cache split or the cost as null for each', () => {
    const line = JSON.stringify({
      type: 'result',
      model_usage_since_last_result: { m: { inputTokens: 1, outputTokens: 2 } },
    });
    expect(claudeFinalUsage(line)?.models).toEqual([
      { model: 'm', input: 1, cacheRead: 0, cacheWrite: 0, cacheWriteSplit: null, output: 2, reportedUsd: null },
    ]);
  });

  it('reports none for a result line with no per-model usage and for text that is not JSON', () => {
    expect(claudeFinalUsage(JSON.stringify({ type: 'result', usage: { output_tokens: 5 } }))).toBeNull();
    expect(claudeFinalUsage(JSON.stringify({ type: 'result', model_usage_since_last_result: {} }))).toBeNull();
    expect(claudeFinalUsage('not json')).toBeNull();
  });
});
