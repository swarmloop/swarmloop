import { withoutLaunchMarkers } from '../../../core/files/legacy-output-name';
import type { AgentRunResult } from '../../../agent/run/runner';

export function combineAgentResults(results: AgentRunResult[]): AgentRunResult | null {
  if (results.length === 0) {
    return null;
  }
  const last = results[results.length - 1];
  const startedAt = results.reduce(
    (min, item) => (item.startedAt < min ? item.startedAt : min),
    results[0]?.startedAt ?? '',
  );
  const finishedAt = results.reduce(
    (max, item) => (item.finishedAt > max ? item.finishedAt : max),
    results[0]?.finishedAt ?? '',
  );
  return {
    responseText: last?.responseText ?? '',
    chatId: last?.chatId ?? null,
    tokensIn: results.reduce((sum, item) => sum + item.tokensIn, 0),
    tokensOut: results.reduce((sum, item) => sum + item.tokensOut, 0),
    usd: results.reduce((sum, item) => sum + item.usd, 0),
    reported: last?.reported ?? null,
    killReason: last?.killReason ?? null,
    backgroundKilled: last?.backgroundKilled ?? false,
    ...endOf(last),
    exitCode: last?.exitCode ?? 0,
    output: foldedOutput(results),
    shellEdits: foldedShellEdits(results),
    resumed: results.some((item) => item.resumed),
    calls: results.reduce((sum, item) => sum + item.calls, 0),
    samples: results.flatMap((item) => item.samples),
    durationMs: results.reduce((max, item) => Math.max(max, item.durationMs), 0),
    startedAt,
    finishedAt,
  };
}

/** What the last launch ended on besides an answer: its usage limit, the outage of its model host or the signal that ended it. */
function endOf(last: AgentRunResult | undefined): Pick<AgentRunResult, 'limit' | 'outage' | 'signal'> {
  return {
    ...(last?.limit ? { limit: last.limit } : {}),
    ...(last?.outage ? { outage: last.outage } : {}),
    ...(last?.signal ? { signal: last.signal } : {}),
  };
}

function outputCovers(later: string, earlier: string): boolean {
  if (later.includes(earlier)) {
    return true;
  }
  const plain = withoutLaunchMarkers(earlier);
  return plain.length > 0 && withoutLaunchMarkers(later).includes(plain);
}

/** The launches whose output the fold keeps: a later output that already contains an earlier launch replaces it. */
function keptLaunches(results: AgentRunResult[]): AgentRunResult[] {
  let kept: AgentRunResult[] = [];
  for (const item of results) {
    const next = item.output ?? '';
    if (!next) {
      continue;
    }
    kept = [...kept.filter((part) => !outputCovers(next, part.output ?? '')), item];
  }
  return kept;
}

/** The kept outputs, one after another. A later output that already contains an earlier launch replaces it. */
function foldedOutput(results: AgentRunResult[]): string | undefined {
  const kept = keptLaunches(results);
  return kept.length > 0 ? kept.map((item) => item.output).join('\n') : undefined;
}

/** The shell edits of the launches whose output is kept: an output a later one covers has its edits in that one. */
function foldedShellEdits(results: AgentRunResult[]): number {
  return keptLaunches(results).reduce((sum, item) => sum + (item.shellEdits ?? 0), 0);
}

/** Plan and ask steps only read, so a refused Write or Edit there says nothing about their answer. */
export function agentFailure(result: AgentRunResult, step: string, mode: string): string | null {
  const denied = mode === 'plan' || mode === 'ask' ? null : refusedWrite(result.output);
  if (denied) {
    return `${step} failed: ${denied}`;
  }
  if (result.killReason) {
    return `process killed: ${result.killReason}`;
  }
  // A launch a person's Stop ended still carries its signal: the launcher throws no wait for a
  // halted run, so the step fails here.
  if (result.signal) {
    return `${step} failed: ended by ${result.signal}`;
  }
  if (result.exitCode !== 0) {
    const detail = shortFailure(result.output);
    return detail ? `${step} failed: ${detail}` : `${step} failed`;
  }
  return null;
}

/** Adds a refused write to a failure, so the cause shows next to the missing section. */
export function withRefusal(message: string, refusal: string | null): string {
  return refusal ? `${message}; a write was refused: ${refusal}` : message;
}

/** The last Write or Edit the stream refused, or null. A refusal fails a step only in agentFailure's modes. */
export function refusedWrite(output: string | undefined): string | null {
  if (!output) {
    return null;
  }
  let message: string | null = null;
  for (const line of output.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{') || !trimmed.includes('permission_denied')) {
      continue;
    }
    try {
      const record = JSON.parse(trimmed) as { subtype?: string; tool_name?: string; message?: string };
      if (record.subtype !== 'permission_denied' || (record.tool_name !== 'Write' && record.tool_name !== 'Edit')) {
        continue;
      }
      const text = typeof record.message === 'string' ? record.message.trim() : '';
      message = (text || 'write permission denied').slice(0, 180);
    } catch {
      continue;
    }
  }
  return message;
}

function shortFailure(output: string | undefined): string {
  const text = (output ?? '').trim();
  if (text.length === 0 || text.length > 500) {
    return '';
  }
  const line = text.split('\n').find((item) => item.trim().length > 0) ?? '';
  return line.trim().slice(0, 180);
}
