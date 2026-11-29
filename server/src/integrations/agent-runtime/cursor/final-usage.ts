import type { FinalUsage } from '../runtime-usage';

function numberFrom(record: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }
  }
  return null;
}

/**
 * The usage the `result` line of Cursor's stream-json output reports. It covers the whole chat session, so a resumed
 * chat's earlier totals are taken off it. It names no model: the launch's.
 */
export function cursorFinalUsage(line: string): FinalUsage | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{')) {
    return null;
  }
  let record: Record<string, unknown>;
  try {
    record = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (record.type !== 'result') {
    return null;
  }
  const usage = record.usage && typeof record.usage === 'object' ? (record.usage as Record<string, unknown>) : {};
  const input = numberFrom(usage, ['input_tokens', 'inputTokens', 'prompt_tokens']);
  const output = numberFrom(usage, ['output_tokens', 'outputTokens', 'completion_tokens']);
  const reportedUsd =
    numberFrom(record, ['total_cost_usd', 'totalCostUsd', 'cost_usd']) ??
    numberFrom(usage, ['total_cost_usd', 'totalCostUsd', 'cost_usd']);
  if (input === null && output === null && reportedUsd === null) {
    return null;
  }
  return {
    models: [
      {
        model: null,
        input: input ?? 0,
        cacheRead: numberFrom(usage, ['cacheReadTokens', 'cache_read_tokens', 'cache_read_input_tokens']) ?? 0,
        cacheWrite: numberFrom(usage, ['cacheWriteTokens', 'cache_write_tokens', 'cache_creation_input_tokens']) ?? 0,
        cacheWriteSplit: null,
        output: output ?? 0,
        reportedUsd,
      },
    ],
    ofSession: true,
  };
}
