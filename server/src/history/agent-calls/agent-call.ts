import type { AgentExchangeEntity } from './agent-exchange.entity';

/** What a row of the log is: a call, or a helper a call started. A `ping` and a `ping-stop` are rows of keep-warm pings, which are no longer sent and stay as history. */
export type AgentCallKind = 'call' | 'helper' | 'ping' | 'ping-stop';

export type CallEndKind = 'done' | 'failed' | 'limit' | 'outage' | 'refused' | 'stopped' | 'timed-out';

/** A row as it is stored. It holds no prompt or answer: those are in `agent_exchange_texts`. */
export type AgentCallRow = AgentExchangeEntity;

/** The rows of some stored visits and which of them have a prompt or an answer stored, without reading either. */
export interface ExchangeLog {
  rows: AgentCallRow[];
  withText: Set<number>;
}

/** What one model used in a call, and what it cost at its prices. */
export interface ModelUsage {
  model: string;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  usd: number;
}

/** A model's prices in USD per million tokens, by kind of token. */
export type ModelPrice = Record<string, number>;

/** One model request of a call, with the prices it was counted at. */
export interface RequestUsage extends ModelUsage {
  price: ModelPrice;
}

/** The task, run or epic a backlog turn is tied to. `general` marks a tie made for a turn that named none. */
export interface Tie {
  task?: string;
  run?: string;
  epic?: string;
  general: boolean;
}

/** What is known when a call starts. Its cost, end and response come later. */
export interface CallStart {
  kind: Exclude<AgentCallKind, 'ping' | 'ping-stop'>;
  startedAt: string;
  parentId?: number;
  previousId?: number;
  replacesId?: number;
  runKey?: string;
  turnKey?: string;
  backlog?: string;
  taskSlug?: string;
  epicKey?: string;
  step?: string;
  plannerLevel?: 'run' | 'epic' | 'backlog';
  purpose?: string;
  startReason?: string;
  attemptId?: string;
  chatId?: string;
  resumed: boolean;
  chatIdleMin?: number;
  runtime: string;
  model: string;
  effort?: string;
  requestText: string;
}

/** How a call ended. The CLI's own totals are kept as a cross-check, never as a cost. */
export interface CallEnd {
  endKind: CallEndKind;
  finishedAt: string;
  durationMs: number;
  responseText: string;
  chatId?: string;
  errorClass?: string;
  errorText?: string;
  exitCode?: number;
  killReason?: string;
  limitWindow?: string;
  limitResetsAt?: string;
  refusedReason?: string;
  stopReason?: string;
  reported?: { usd: number; tokensIn: number; tokensOut: number };
}

/** The rows a dead process left open: an attempt's or a backlog turn's. */
export type OpenScope = { attemptId: string } | { turnKey: string };

/** What rows of the log add up to, in the figures a visit shows: tokens in are input, cache read and cache write. */
export function figuresOf(rows: readonly AgentCallRow[]): { tokensIn: number; tokensOut: number; usd: number } {
  return {
    tokensIn: rows.reduce((sum, row) => sum + row.inputTokens + row.cacheReadTokens + row.cacheWriteTokens, 0),
    tokensOut: rows.reduce((sum, row) => sum + row.outputTokens, 0),
    usd: rows.reduce((sum, row) => sum + row.ownUsd, 0),
  };
}

/**
 * The runtime and model of the newest call of a step in the rows: a helper's row carries the helper's model and a
 * refused start never ran, so neither counts. The rows of a reviewer or the report belong to `code-review`.
 */
export function ranOn(rows: readonly AgentCallRow[], step: string): { runtime: string; model: string } | null {
  const own = rows.filter(
    (row) =>
      row.kind === 'call' &&
      row.endKind !== 'refused' &&
      row.runtime !== null &&
      (row.step === step || row.step?.startsWith(`${step}-`)),
  );
  const last = own.at(-1);
  return last?.runtime ? { runtime: last.runtime, model: last.model } : null;
}
