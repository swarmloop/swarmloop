import type { FinalCacheWrite, FinalModelUsage, FinalUsage } from '../runtime-usage';

function numberFrom(record: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }
  }
  return null;
}

function objectFrom(record: Record<string, unknown>, keys: string[]): Record<string, unknown> | null {
  for (const key of keys) {
    const value = record[key];
    if (value && typeof value === 'object') {
      return value as Record<string, unknown>;
    }
  }
  return null;
}

/** The cache writes of one model by the length of the cache they went to, or null when the entry reports neither. */
function cacheWriteSplitOf(entry: Record<string, unknown>): FinalCacheWrite | null {
  const created = objectFrom(entry, ['cacheCreation', 'cache_creation']);
  if (!created) {
    return null;
  }
  const fiveMinute = numberFrom(created, ['ephemeral_5m_input_tokens', 'ephemeral5mInputTokens']);
  const oneHour = numberFrom(created, ['ephemeral_1h_input_tokens', 'ephemeral1hInputTokens']);
  return fiveMinute === null && oneHour === null ? null : { fiveMinute: fiveMinute ?? 0, oneHour: oneHour ?? 0 };
}

function modelUsageOf(model: string, entry: Record<string, unknown>): FinalModelUsage {
  return {
    model,
    input: numberFrom(entry, ['inputTokens', 'input_tokens']) ?? 0,
    cacheRead: numberFrom(entry, ['cacheReadInputTokens', 'cache_read_input_tokens']) ?? 0,
    cacheWrite: numberFrom(entry, ['cacheCreationInputTokens', 'cache_creation_input_tokens']) ?? 0,
    cacheWriteSplit: cacheWriteSplitOf(entry),
    output: numberFrom(entry, ['outputTokens', 'output_tokens']) ?? 0,
    reportedUsd: numberFrom(entry, ['costUSD', 'cost_usd']),
  };
}

/**
 * The usage a `result` line of Claude Code's stream-json output reports as final: `model_usage_since_last_result` holds
 * one entry per model, for everything the launch did since the previous result line. The per-message lines before it
 * under-report their output, because Claude Code writes them before the message has finished. Any other line gives null.
 */
export function claudeFinalUsage(line: string): FinalUsage | null {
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
  const byModel = record.type === 'result' ? record.model_usage_since_last_result : null;
  if (!byModel || typeof byModel !== 'object') {
    return null;
  }
  const models = Object.entries(byModel as Record<string, unknown>).flatMap(([model, entry]) =>
    entry && typeof entry === 'object' ? [modelUsageOf(model, entry as Record<string, unknown>)] : [],
  );
  return models.length === 0 ? null : { models, ofSession: false };
}
