import { runtimeFor } from '../../integrations/agent-runtime/agent-runtime.registry';
import type { ModelPrice } from '../limits/limits';
import { withDeclaredCacheRates } from './declared-cache-rates';

function row(over: Partial<ModelPrice> = {}): ModelPrice {
  return {
    inputPerMillion: 4,
    outputPerMillion: 20,
    cacheReadPerMillion: null,
    cacheWritePerMillion: null,
    cacheWrite5mPerMillion: null,
    cacheWrite1hPerMillion: null,
    ...over,
  };
}

describe('withDeclaredCacheRates', () => {
  it('a Claude row lacking cache rates keeps read and write null', () => {
    const [filled] = Object.values(withDeclaredCacheRates({ 'claude-opus-5.5': row() }, 'claude'));
    expect(filled).toMatchObject({ cacheReadPerMillion: null, cacheWritePerMillion: null });
  });

  it('prices a Claude write at the 1-hour column over a plain write rate', () => {
    const prices = { 'claude-opus-5.5': row({ cacheWritePerMillion: 2, cacheWrite1hPerMillion: 6 }) };
    expect(withDeclaredCacheRates(prices, 'claude')['claude-opus-5.5']?.cacheWritePerMillion).toBe(6);
  });

  it('prices writes at the 5-minute column when the runtime declares a 5-minute cache', () => {
    jest.replaceProperty(runtimeFor('claude'), 'cacheMinutes', 5);
    try {
      const prices = { 'claude-opus-5.5': row({ cacheWrite5mPerMillion: 3, cacheWrite1hPerMillion: 6 }) };
      expect(withDeclaredCacheRates(prices, 'claude')['claude-opus-5.5']?.cacheWritePerMillion).toBe(3);
    } finally {
      jest.restoreAllMocks();
    }
  });

  it('prices writes at the 1-hour column the runtime declares, over the 5-minute one', () => {
    const prices = { 'claude-opus-5.5': row({ cacheWrite5mPerMillion: 5, cacheWrite1hPerMillion: 9 }) };
    expect(withDeclaredCacheRates(prices, 'claude')['claude-opus-5.5']?.cacheWritePerMillion).toBe(9);
  });

  it('keeps a rate the page has over the declared one', () => {
    const prices = { 'claude-opus-5.5': row({ cacheReadPerMillion: 0.5, cacheWritePerMillion: 6 }) };
    expect(withDeclaredCacheRates(prices, 'claude')['claude-opus-5.5']).toMatchObject({
      cacheReadPerMillion: 0.5,
      cacheWritePerMillion: 6,
    });
  });

  it('leaves a row with no cache rates null for a runtime that declares no cache', () => {
    const filled = withDeclaredCacheRates({ 'gpt-5.5': row() }, 'codex');
    expect(filled['gpt-5.5']).toMatchObject({ cacheReadPerMillion: null, cacheWritePerMillion: null });
  });

  it('takes the plain write rate, else a column, when the runtime declares no cache', () => {
    const prices = {
      a: row({ cacheWrite5mPerMillion: 3 }),
      b: row({ cacheWritePerMillion: 2, cacheWrite1hPerMillion: 6 }),
    };
    const filled = withDeclaredCacheRates(prices, 'codex');
    expect([filled.a?.cacheWritePerMillion, filled.b?.cacheWritePerMillion]).toEqual([3, 2]);
  });
});
