/** What a request wrote to the cache, by the length of the cache it went to. */
export interface CacheWriteSplit {
  fiveMinute: number;
  oneHour: number;
}

/** One model request as a stream line states it. `messageId` and `model` are null when the line has none (a Codex turn). */
export interface RawRequest {
  messageId: string | null;
  model: string | null;
  parentToolUseId: string | null;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  /** The cache writes by cache length, when the line reports them; null for a Codex turn and a line without the split. */
  cacheWriteSplit: CacheWriteSplit | null;
  output: number;
}

/** What one line of a CLI's stream says, in the common shape every runtime's reader gives. */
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
