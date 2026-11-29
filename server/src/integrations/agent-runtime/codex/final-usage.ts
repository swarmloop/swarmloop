import type { FinalUsage } from '../runtime-usage';

function tokensOf(usage: Record<string, unknown>, key: string): number {
  const value = usage[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/**
 * The usage a `turn.completed` line of Codex's JSON output reports. It is the turn's own and already final, so a
 * launch's final usage is the sum of its turns. Codex counts the cached tokens inside `input_tokens`. It names no model
 * and reports no cost.
 */
export function codexFinalUsage(line: string): FinalUsage | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{')) {
    return null;
  }
  let record: { type?: unknown; usage?: unknown };
  try {
    record = JSON.parse(trimmed) as typeof record;
  } catch {
    return null;
  }
  if (record.type !== 'turn.completed' || !record.usage || typeof record.usage !== 'object') {
    return null;
  }
  const usage = record.usage as Record<string, unknown>;
  const cacheRead = tokensOf(usage, 'cached_input_tokens');
  return {
    models: [
      {
        model: null,
        input: Math.max(0, tokensOf(usage, 'input_tokens') - cacheRead),
        cacheRead,
        cacheWrite: 0,
        cacheWriteSplit: null,
        output: tokensOf(usage, 'output_tokens'),
        reportedUsd: null,
      },
    ],
    ofSession: false,
  };
}
