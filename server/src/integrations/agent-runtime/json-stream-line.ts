import type { CacheWriteSplit, RawRequest, StreamPiece } from './runtime-stream';

const INPUT_KEYS = ['input_tokens', 'inputTokens', 'prompt_tokens'];
const OUTPUT_KEYS = ['output_tokens', 'outputTokens', 'completion_tokens'];
const CACHE_READ_KEYS = ['cacheReadTokens', 'cache_read_tokens', 'cache_read_input_tokens'];
const CACHE_WRITE_KEYS = ['cacheWriteTokens', 'cache_write_tokens', 'cache_creation_input_tokens'];
const COST_KEYS = ['total_cost_usd', 'totalCostUsd', 'cost_usd'];
const CHAT_KEYS = ['session_id', 'sessionId', 'chat_id', 'chatId'];
const BACKGROUND_SUBTYPES = ['task_notification', 'task_updated', 'background_tasks_changed'];

/** The record of one stream line, or null when the line is not a JSON object. */
export function parseStreamRecord(line: string): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') {
    return null;
  }
  return parsed as Record<string, unknown>;
}

/** The lines of a stream that writes `result`, `assistant`, `system`, `thinking`, `tool_call`, `user` and `error` records. */
export function readJsonStreamLine(line: string): StreamPiece | null {
  const record = parseStreamRecord(line);
  return record ? jsonStreamPiece(record) : null;
}

/** What one record of that stream says. A runtime whose stream adds its own records starts from this piece. */
export function jsonStreamPiece(record: Record<string, unknown>): StreamPiece {
  const usage = usageOf(record);
  const text = textFrom(record);
  const guessed = guessLineTokens(record, text);
  return {
    tokensIn: numberFrom(usage, INPUT_KEYS),
    tokensOut: numberFrom(usage, OUTPUT_KEYS),
    cacheRead: numberFrom(usage, CACHE_READ_KEYS),
    cacheWrite: numberFrom(usage, CACHE_WRITE_KEYS),
    reportedUsd: numberFrom(record, COST_KEYS) ?? numberFrom(usage, COST_KEYS),
    guessedIn: guessed.tokensIn,
    guessedOut: guessed.tokensOut,
    guessKind: guessed.kind,
    result: record.type === 'result',
    stops: record.type === 'result',
    addUsage: false,
    finalMessage: record.type === 'assistant' && !('timestamp_ms' in record) && text !== null,
    chatId: stringFrom(record, CHAT_KEYS),
    taskEnded: isTaskNotification(record) && isEndedStatus(record.status),
    backgroundEvent: backgroundEventOf(record),
    text: record.type === 'error' ? (failureMessage(record) ?? text) : text,
    replaceText: record.type === 'result' && text !== null,
    request: assistantRequest(record, usage),
  };
}

export function numberFrom(record: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }
  }
  return null;
}

export function stringFrom(record: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.length > 0) {
      return value;
    }
  }
  return null;
}

/** The usage block of a record: the one in its message, with the one on the record itself over it. */
export function usageOf(record: Record<string, unknown>): Record<string, unknown> {
  const message = record.message;
  const nested = message && typeof message === 'object' ? (message as { usage?: unknown }).usage : undefined;
  return {
    ...(nested && typeof nested === 'object' ? (nested as Record<string, unknown>) : {}),
    ...(record.usage && typeof record.usage === 'object' ? (record.usage as Record<string, unknown>) : {}),
  };
}

/** The message of a failure record, from `message` or from `error` as a string or an object. */
export function failureMessage(record: Record<string, unknown>): string | null {
  if (typeof record.message === 'string' && record.message.length > 0) {
    return record.message;
  }
  const error = record.error;
  if (typeof error === 'string' && error.length > 0) {
    return error;
  }
  if (error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string') {
    const message = (error as { message: string }).message;
    return message.length > 0 ? message : null;
  }
  return null;
}

function isEndedStatus(status: unknown): boolean {
  return status === 'stopped' || status === 'killed';
}

function backgroundEventOf(record: Record<string, unknown>): StreamPiece['backgroundEvent'] {
  if (record.type !== 'system' || typeof record.subtype !== 'string' || !BACKGROUND_SUBTYPES.includes(record.subtype)) {
    return null;
  }
  const statuses = taskStatuses(record);
  return statuses.length > 0 && statuses.every(isEndedStatus) ? 'ended' : 'other';
}

/** Task statuses of a background event, from `status`, `patch.status` and `tasks[].status`. The summary text is never read. */
function taskStatuses(record: Record<string, unknown>): unknown[] {
  const patch = record.patch && typeof record.patch === 'object' ? (record.patch as { status?: unknown }) : {};
  const tasks = Array.isArray(record.tasks) ? record.tasks : [];
  return [
    record.status,
    patch.status,
    ...tasks.map((task) => (task && typeof task === 'object' ? (task as { status?: unknown }).status : undefined)),
  ].filter((status) => status !== undefined);
}

function isTaskNotification(record: Record<string, unknown>): boolean {
  return record.type === 'system' && record.subtype === 'task_notification';
}

function textFrom(record: Record<string, unknown>): string | null {
  if (typeof record.result === 'string') {
    return record.result;
  }
  const message = record.message;
  if (!message || typeof message !== 'object') {
    return null;
  }
  const content = (message as { content?: unknown }).content;
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return null;
  }
  const text = content
    .map((part) => {
      if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
        return (part as { text: string }).text;
      }
      return '';
    })
    .join('');
  return text.length > 0 ? text : null;
}

/** The cache writes of a usage block by the length of the cache they went to, or null when it reports neither. */
function cacheWriteSplitOf(usage: Record<string, unknown>): CacheWriteSplit | null {
  const created = usage.cache_creation;
  if (!created || typeof created !== 'object') {
    return null;
  }
  const split = created as Record<string, unknown>;
  const fiveMinute = numberFrom(split, ['ephemeral_5m_input_tokens']);
  const oneHour = numberFrom(split, ['ephemeral_1h_input_tokens']);
  return fiveMinute === null && oneHour === null ? null : { fiveMinute: fiveMinute ?? 0, oneHour: oneHour ?? 0 };
}

/** An assistant message as one request. Null for every other line. */
function assistantRequest(record: Record<string, unknown>, usage: Record<string, unknown>): RawRequest | null {
  const message = record.message;
  if (record.type !== 'assistant' || !message || typeof message !== 'object') {
    return null;
  }
  const { id, model, usage: messageUsage } = message as { id?: unknown; model?: unknown; usage?: unknown };
  if (typeof id !== 'string' || !messageUsage || typeof messageUsage !== 'object') {
    return null;
  }
  return {
    messageId: id,
    model: typeof model === 'string' ? model : null,
    parentToolUseId: typeof record.parent_tool_use_id === 'string' ? record.parent_tool_use_id : null,
    input: numberFrom(usage, INPUT_KEYS) ?? 0,
    cacheRead: numberFrom(usage, CACHE_READ_KEYS) ?? 0,
    cacheWrite: numberFrom(usage, CACHE_WRITE_KEYS) ?? 0,
    cacheWriteSplit: cacheWriteSplitOf(usage),
    output: numberFrom(usage, OUTPUT_KEYS) ?? 0,
  };
}

/** What one line adds to a usage guess, for a stream that reports usage only on its result line. */
function guessLineTokens(
  record: Record<string, unknown>,
  text: string | null,
): { kind: StreamPiece['guessKind']; tokensIn: number; tokensOut: number } {
  if (record.type === 'thinking') {
    return { kind: 'output', tokensIn: 0, tokensOut: tokensOf(typeof record.text === 'string' ? record.text : '') };
  }
  if (record.type === 'assistant') {
    return { kind: 'output', tokensIn: 0, tokensOut: tokensOf(text ?? '') };
  }
  if (record.type === 'user') {
    return { kind: 'user', tokensIn: tokensOf(text ?? ''), tokensOut: 0 };
  }
  if (record.type === 'tool_call') {
    const { args, result } = toolParts(record);
    if (record.subtype === 'completed') {
      return { kind: 'tool-result', tokensIn: tokensOf(result), tokensOut: 0 };
    }
    return { kind: 'output', tokensIn: 0, tokensOut: tokensOf(args) };
  }
  return { kind: 'none', tokensIn: 0, tokensOut: 0 };
}

function toolParts(record: Record<string, unknown>): { args: unknown; result: unknown } {
  const call = record.tool_call;
  if (!call || typeof call !== 'object') {
    return { args: null, result: null };
  }
  for (const body of Object.values(call as Record<string, unknown>)) {
    if (body && typeof body === 'object') {
      const item = body as { args?: unknown; result?: unknown };
      return { args: item.args ?? null, result: item.result ?? null };
    }
  }
  return { args: null, result: null };
}

function tokensOf(value: unknown): number {
  if (value === null || value === undefined) {
    return 0;
  }
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length === 0 ? 0 : Math.ceil(text.length / 4);
}
