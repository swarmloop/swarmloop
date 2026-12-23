import {
  failureMessage,
  jsonStreamPiece,
  numberFrom,
  parseStreamRecord,
  stringFrom,
  usageOf,
} from '../json-stream-line';
import type { StreamPiece } from '../runtime-stream';

/** The lines of a Codex stream: the records every JSON stream writes, and its thread, item and turn records. */
export function readCodexStreamLine(line: string): StreamPiece | null {
  const record = parseStreamRecord(line);
  if (!record) {
    return null;
  }
  const shared = jsonStreamPiece(record);
  const message = agentMessage(record);
  const piece: StreamPiece = {
    ...shared,
    chatId: record.type === 'thread.started' ? stringFrom(record, ['thread_id']) : shared.chatId,
    text: message ?? (record.type === 'turn.failed' ? (failureMessage(record) ?? shared.text) : shared.text),
    replaceText: message !== null || shared.replaceText,
  };
  return record.type === 'turn.completed' ? completedTurn(record, piece) : piece;
}

/** A turn reports its own usage, with its cached input counted inside its input. It is one request with no id and no model. */
function completedTurn(record: Record<string, unknown>, piece: StreamPiece): StreamPiece {
  const cached = numberFrom(usageOf(record), ['cached_input_tokens']);
  const tokensIn = piece.tokensIn === null || cached === null ? piece.tokensIn : Math.max(0, piece.tokensIn - cached);
  return {
    ...piece,
    tokensIn,
    cacheRead: cached,
    result: true,
    addUsage: true,
    request: {
      messageId: null,
      model: null,
      parentToolUseId: null,
      input: tokensIn ?? 0,
      cacheRead: cached ?? 0,
      cacheWrite: piece.cacheWrite ?? 0,
      cacheWriteSplit: null,
      output: piece.tokensOut ?? 0,
    },
  };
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
