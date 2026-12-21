import type { Logger } from '@nestjs/common';
import type { AgentRunResult } from '../../../agent/run/result';
import type { PricedRequest } from '../../../agent/stream/request-usage';
import type { ChatUsage } from '../../../agent/stream/since-recorded';
import type { Clock } from '../../../core/clock';
import type { WorkOwner } from '../../../core/runtime/background-work';
import type { CallStart, RequestUsage } from '../../../history/agent-calls/agent-call';
import type { AgentCallRepository } from '../../../history/agent-calls/agent-call.repository';
import { endOf } from './call-end';
import type { CallOutcome } from './call-end';
import { loggedPrice } from '../limits/uncounted-usage';

/** What is known of the owner and the chat before a launch: what they spent, and what the chat last reported. */
export interface SpendBefore {
  spentUsd: number;
  chatSpentUsd: number;
  prior: ChatUsage;
}

/** The usage a request adds on top of what the same message id already counted. */
function difference(next: PricedRequest, last: PricedRequest | undefined): RequestUsage {
  return {
    model: next.model,
    input: next.input - (last?.input ?? 0),
    cacheRead: next.cacheRead - (last?.cacheRead ?? 0),
    cacheWrite: next.cacheWrite - (last?.cacheWrite ?? 0),
    output: next.output - (last?.output ?? 0),
    usd: next.usd - (last?.usd ?? 0),
    price: loggedPrice(next.price),
  };
}

/**
 * The row of one launch, and the rows of the helpers it starts. Each model request is persisted as it streams, so a
 * launch that dies keeps what it spent. A message id counts once, with its latest usage. The CLI's final usage for the
 * launch then replaces, model by model, what its lines counted: the difference goes to the row of that model.
 */
export class OpenCall {
  /** The ids of the launch's row and of its helpers' rows, in the order they were opened. */
  readonly ids: number[];
  private readonly counted = new Map<string, PricedRequest>();
  private readonly helperRows = new Map<string, number>();
  /** The launch each counted entry came from. A call can run several launches, each with its own final usage. */
  private readonly launchOf = new Map<string, string>();
  private writes: Promise<void> = Promise.resolve();

  constructor(
    readonly id: number,
    readonly before: SpendBefore,
    private readonly draft: CallStart,
    private readonly calls: AgentCallRepository,
    private readonly clock: Clock,
    private readonly logger: Logger,
    private readonly work: WorkOwner,
    private readonly ended: (call: OpenCall) => void = () => undefined,
  ) {
    this.ids = [id];
  }

  /** Resolves when every request taken so far is persisted, and any write those queued is persisted. */
  idle(): Promise<void> {
    return this.work.settled();
  }

  /** Takes one model request as the stream gives it. `launch` names the launch of the call that streamed it. */
  readonly onRequest = (request: PricedRequest, launch = ''): void => {
    this.writes = this.work.track(
      this.writes.then(() => this.count(request, launch)).catch((error: unknown) => this.logger.error(error)),
    );
  };

  /**
   * Takes the summed final usage of each model one launch's CLI reported, and makes what that launch stored for the
   * models those. What the call's other launches stored stays.
   */
  readonly onFinal = (finals: PricedRequest[], launch = ''): void => {
    this.writes = this.work.track(
      this.writes.then(() => this.correct(finals, launch)).catch((error: unknown) => this.logger.error(error)),
    );
  };

  /** Ends the launch's row and its helpers' rows, once every request is persisted. */
  async finish(outcome: CallOutcome, stopped: boolean): Promise<void> {
    await this.writes;
    if ('result' in outcome) {
      await this.addUnstreamed(outcome.result);
    }
    const end = endOf(outcome, stopped, {
      iso: this.clock.iso(),
      durationMs: Math.max(0, this.clock.now() - Date.parse(this.draft.startedAt)),
    });
    await this.calls.finish(this.id, end);
    this.ended(this);
    const { chatId: _chat, reported: _reported, responseText: _text, ...helperEnd } = end;
    await Promise.all(
      [...this.helperRows.values()].map((id) => this.calls.finish(id, { ...helperEnd, responseText: '' })),
    );
  }

  /**
   * What the result charges beyond the streamed requests (a model with no price row, or a runtime that streamed none)
   * is kept as one more request, so the log holds the whole cost the call was charged.
   */
  private async addUnstreamed(result: AgentRunResult): Promise<void> {
    const streamed = [...this.counted.values()].reduce((sum, request) => sum + request.usd, 0);
    const usd = result.usd - streamed;
    if (usd <= 1e-9) {
      return;
    }
    const none = this.counted.size === 0;
    await this.calls.addRequest(
      this.id,
      {
        model: this.draft.model,
        input: none ? result.tokensIn : 0,
        cacheRead: 0,
        cacheWrite: 0,
        output: none ? result.tokensOut : 0,
        usd,
        price: {},
      },
      none ? undefined : null,
    );
  }

  /**
   * For each model, the final usage of a launch less everything that launch stored for it on the call's and the
   * helpers' rows, corrections included, written to one row: the call's when it counted the model, else the helper's
   * that did. The difference may be negative. It is kept in `counted` like a request, so that nothing is counted twice.
   */
  private async correct(finals: PricedRequest[], launch: string): Promise<void> {
    for (const final of finals) {
      const stored = this.storedOf(final, launch);
      const owed = difference(final, stored);
      const tokens = [owed.input, owed.cacheRead, owed.cacheWrite, owed.output];
      if (tokens.every((count) => count === 0) && Math.abs(owed.usd) < 1e-9) {
        continue;
      }
      const row = this.rowHolding(final.model);
      await this.calls.addRequest(row, owed, null);
      const key = `${row}:final:${launch}:${final.model}`;
      this.launchOf.set(key, launch);
      const before = this.counted.get(key);
      this.counted.set(key, {
        ...final,
        input: (before?.input ?? 0) + owed.input,
        cacheRead: (before?.cacheRead ?? 0) + owed.cacheRead,
        cacheWrite: (before?.cacheWrite ?? 0) + owed.cacheWrite,
        output: (before?.output ?? 0) + owed.output,
        usd: (before?.usd ?? 0) + owed.usd,
      });
    }
    await this.calls.markUsageFinal(this.ids);
  }

  /** What the rows hold for the model of `like` from one launch, as one request. */
  private storedOf(like: PricedRequest, launch: string): PricedRequest {
    const stored = { ...like, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, usd: 0 };
    for (const [key, request] of this.counted) {
      if (request.model === like.model && this.launchOf.get(key) === launch) {
        stored.input += request.input;
        stored.cacheRead += request.cacheRead;
        stored.cacheWrite += request.cacheWrite;
        stored.output += request.output;
        stored.usd += request.usd;
      }
    }
    return stored;
  }

  /** The launch's row when it counted the model, else the first row that did, else the launch's row. */
  private rowHolding(model: string): number {
    const rows = [...this.counted]
      .filter(([, request]) => request.model === model)
      .map(([key]) => Number(key.slice(0, key.indexOf(':'))));
    return rows.includes(this.id) ? this.id : (rows[0] ?? this.id);
  }

  private async count(request: PricedRequest, launch: string): Promise<void> {
    const row = await this.rowOf(request);
    const key = `${row}:${request.messageId}`;
    this.launchOf.set(key, launch);
    await this.calls.addRequest(
      row,
      difference(request, this.counted.get(key)),
      request.input + request.cacheRead + request.cacheWrite,
    );
    this.counted.set(key, request);
  }

  /** The row a request belongs to: the launch's own, or its helper's, opened on the helper's first request. */
  private async rowOf(request: PricedRequest): Promise<number> {
    const helper = request.parentToolUseId;
    if (helper === null) {
      return this.id;
    }
    const known = this.helperRows.get(helper);
    if (known !== undefined) {
      return known;
    }
    const id = await this.calls.open({
      ...this.draft,
      kind: 'helper',
      parentId: this.id,
      previousId: undefined,
      replacesId: undefined,
      startReason: undefined,
      chatId: undefined,
      resumed: false,
      chatIdleMin: undefined,
      model: request.model,
      requestText: '',
    });
    this.helperRows.set(helper, id);
    this.ids.push(id);
    return id;
  }
}
