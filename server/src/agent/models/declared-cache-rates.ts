import { runtimeFor, type RuntimeName } from '../../integrations/agent-runtime/agent-runtime.registry';
import type { ModelPrice } from '../limits/limits';

/** The cache lifetimes, in minutes, that the price page has a write column for. */
const FIVE_MINUTES = 5;
const ONE_HOUR = 60;

/**
 * Picks the cache write rate of each price row by the cache lifetime the runtime declares: 60 minutes is the page's 1-hour
 * column and 5 minutes its 5-minute column, each ahead of the plain write rate. A runtime that declares none keeps the
 * plain write rate, else the 1-hour or 5-minute column. A rate the page lacks stays null and is priced at the input rate
 * by `priceTokens`, never at 0.
 */
export function withDeclaredCacheRates(
  prices: Record<string, ModelPrice>,
  runtime: RuntimeName,
): Record<string, ModelPrice> {
  const minutes = runtimeFor(runtime).cacheMinutes;
  const filled: Record<string, ModelPrice> = {};
  for (const [slug, row] of Object.entries(prices)) {
    filled[slug] = { ...row, cacheWritePerMillion: writeRate(row, minutes) };
  }
  return filled;
}

function writeRate(row: ModelPrice, minutes: number | null): number | null {
  if (minutes === ONE_HOUR) {
    return row.cacheWrite1hPerMillion ?? row.cacheWritePerMillion;
  }
  if (minutes === FIVE_MINUTES) {
    return row.cacheWrite5mPerMillion ?? row.cacheWritePerMillion;
  }
  return row.cacheWritePerMillion ?? row.cacheWrite1hPerMillion ?? row.cacheWrite5mPerMillion ?? null;
}
