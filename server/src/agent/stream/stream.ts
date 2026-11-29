import { guessLineTokens } from './guess';
import { sinceRecorded, type ChatUsage } from './since-recorded';
import { cacheReadOf, numberFrom, type RawRequest, readRawRequest, uncachedInput, usageOf } from './usage';

export interface StreamPiece {
  tokensIn: number | null;
  tokensOut: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  reportedUsd: number | null;
  guessedIn: number;
  guessedOut: number;
  guessKind: 'user' | 'output' | 'tool-result' | 'none';
  result: boolean;
  /** Cursor and Claude end the process with one result line. A Codex turn does not. */
  stops: boolean;
  /** A Codex turn reports its own tokens. A result line is the whole call and replaces them. */
  addUsage: boolean;
  /** The finished assistant message. Partials carry timestamp_ms and are not this. */
  finalMessage: boolean;
  chatId: string | null;
  /** A background task ended with `stopped` or `killed`. */
  taskEnded: boolean;
  /** A system task or background event: `ended` when every task in it is stopped or killed, `other` otherwise. */
  backgroundEvent: 'ended' | 'other' | null;
  text: string | null;
  replaceText: boolean;
  /** One model request of a Claude assistant message or a Codex turn, as the line states it. */
  request: RawRequest | null;
}

interface CountedUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reportedUsd: number | null;
}

export function readStreamLine(line: string): StreamPiece | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  const usage = usageOf(record);
  const text = textFrom(record);
  const guessed = guessLineTokens(record, text);
  return {
    tokensIn: uncachedInput(record, usage),
    tokensOut: numberFrom(usage, ['output_tokens', 'outputTokens', 'completion_tokens']),
    cacheRead: cacheReadOf(record, usage),
    cacheWrite: numberFrom(usage, ['cacheWriteTokens', 'cache_write_tokens', 'cache_creation_input_tokens']),
    reportedUsd:
      numberFrom(record, ['total_cost_usd', 'totalCostUsd', 'cost_usd']) ??
      numberFrom(usage, ['total_cost_usd', 'totalCostUsd', 'cost_usd']),
    guessedIn: guessed.tokensIn,
    guessedOut: guessed.tokensOut,
    guessKind: guessed.kind,
    result: record.type === 'result' || record.type === 'turn.completed',
    stops: record.type === 'result',
    addUsage: record.type === 'turn.completed',
    finalMessage: record.type === 'assistant' && !('timestamp_ms' in record) && text !== null,
    chatId:
      record.type === 'thread.started'
        ? stringFrom(record, ['thread_id'])
        : stringFrom(record, ['session_id', 'sessionId', 'chat_id', 'chatId']),
    taskEnded: isTaskNotification(record) && isEndedStatus(record.status),
    backgroundEvent: backgroundEventOf(record),
    text: record.type === 'item.completed' ? (agentMessage(record) ?? text) : (failureText(record) ?? text),
    replaceText: (record.type === 'result' && text !== null) || agentMessage(record) !== null,
    request: readRawRequest(record),
  };
}

const BACKGROUND_SUBTYPES = ['task_notification', 'task_updated', 'background_tasks_changed'];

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

function agentMessage(record: Record<string, unknown>): string | null {
  const item = record.item;
  if (!item || typeof item !== 'object') {
    return null;
  }
  const message = item as { type?: unknown; text?: unknown };
  if (message.type !== 'agent_message' || typeof message.text !== 'string' || message.text.length === 0) {
    return null;
  }
  return message.text;
}

function failureText(record: Record<string, unknown>): string | null {
  if (record.type !== 'turn.failed' && record.type !== 'error') {
    return null;
  }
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

/** The finished assistant message is the step answer. A later result line does not replace it. */
export function takeAnswer(current: string, locked: boolean, piece: StreamPiece): { text: string; locked: boolean } {
  if (piece.finalMessage && piece.text) {
    return { text: piece.text, locked: true };
  }
  if (locked || !piece.text) {
    return { text: current, locked };
  }
  return { text: piece.replaceText ? piece.text : current + piece.text, locked };
}

export function partOfTotal(total: CountedUsage, prompt: number, recorded: ChatUsage): CountedUsage {
  const promptOwn = sinceRecorded(prompt, recorded.tokensIn);
  const share = prompt > 0 ? promptOwn / prompt : 0;
  const cacheRead = Math.round(total.cacheRead * share);
  const cacheWrite = Math.round(total.cacheWrite * share);
  return {
    input: Math.max(0, promptOwn - cacheRead - cacheWrite),
    output: sinceRecorded(total.output, recorded.tokensOut),
    cacheRead,
    cacheWrite,
    reportedUsd: total.reportedUsd === null ? null : sinceRecorded(total.reportedUsd, recorded.usd),
  };
}

function stringFrom(record: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.length > 0) {
      return value;
    }
  }
  return null;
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
