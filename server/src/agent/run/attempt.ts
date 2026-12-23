import { type DecisionWatch, hasModelDecision, type ModelPrice, noteDecision, priceTokens } from '../limits/limits';
import type { FinalUsage } from '../../integrations/agent-runtime/runtime-usage';
import { sinceRecorded, type ChatUsage } from '../stream/since-recorded';
import { FinalTally, priceFinal } from '../stream/final-usage';
import { type PricedRequest, RequestLedger } from '../stream/request-usage';
import type { StreamPiece } from '../../integrations/agent-runtime/runtime-stream';
import { takeAnswer } from '../stream/stream';
import { addGuessedLine, emptyUsageGuess } from '../stream/guess';

interface AttemptBilling {
  model: string;
  prices: Record<string, ModelPrice>;
  /** The chat's previous reported session totals. A result line that reports the whole session is taken against them. */
  prior: ChatUsage;
  /** The launch's final usage that one stream line reports, as its runtime reads it, or null. */
  finalUsage: (line: string) => FinalUsage | null;
  /** What one stream line says, as its runtime reads it, or null when the line is not a stream event. */
  readStreamLine: (line: string) => StreamPiece | null;
  /** Tells this launch's synthetic request ids from those of the other launches of one call. */
  idPrefix?: string;
}

interface AttemptUsage {
  tokensIn: number;
  tokensOut: number;
  usd: number;
}

/** Reads the stream of one attempt into its usage, its answer text, and the model decision. */
export class AttemptMeter {
  private tokensIn = 0;
  private tokensOut = 0;
  private cacheRead = 0;
  private cacheWrite = 0;
  private readonly guess = emptyUsageGuess();
  private billedFromStream = false;
  private reportedUsd: number | null = null;
  /** The counted usage came from a result line, which covers a whole session. */
  private fromResult = false;
  private decision: DecisionWatch = { text: '', locked: false };
  private responseText = '';
  private answerLocked = false;
  private resultSeen = false;
  private endedAfterResult = false;
  private backgroundEnded = false;
  private contentBeforeResult = false;
  private readonly ledger: RequestLedger;
  private readonly tally = new FinalTally();
  /** The final usage of each line `ingest` read, until `count` takes it. */
  private readonly finals = new WeakMap<StreamPiece, FinalUsage>();

  constructor(
    private readonly billing: AttemptBilling,
    private readonly onRequest?: (request: PricedRequest, launch?: string) => void,
    /** Called with the summed final usage of each model whenever a line reports one. */
    private readonly onFinal?: (finals: PricedRequest[], launch?: string) => void,
  ) {
    this.ledger = new RequestLedger(billing.prices, billing.model, billing.idPrefix);
  }

  /** Notes the decision in one complete stream line. Returns the parsed piece, or null when the line is not a stream event. */
  ingest(line: string): StreamPiece | null {
    const piece = this.billing.readStreamLine(line);
    this.decision = noteDecision(this.decision, piece);
    const final = piece ? this.billing.finalUsage(line) : null;
    if (piece && final) {
      this.finals.set(piece, final);
    }
    return piece;
  }

  /** Adds a piece from `ingest` to the usage and the answer. The caller runs this after the session write, as the stream order requires. */
  count(piece: StreamPiece): void {
    this.endedAfterResult ||= this.resultSeen && piece.taskEnded;
    this.noteBeforeResult(piece);
    this.resultSeen ||= piece.stops;
    this.noteResultUsage(piece);
    this.tokensIn = this.add(this.tokensIn, piece.tokensIn, piece.addUsage);
    this.tokensOut = this.add(this.tokensOut, piece.tokensOut, piece.addUsage);
    this.cacheRead = this.add(this.cacheRead, piece.cacheRead, piece.addUsage);
    this.cacheWrite = this.add(this.cacheWrite, piece.cacheWrite, piece.addUsage);
    if (piece.reportedUsd !== null) {
      this.reportedUsd = piece.reportedUsd;
      this.billedFromStream = true;
    }
    if (!this.billedFromStream) {
      addGuessedLine(this.guess, piece);
    }
    if (piece.text || piece.finalMessage) {
      const next = takeAnswer(this.responseText, this.answerLocked, piece);
      this.responseText = next.text;
      this.answerLocked = next.locked;
    }
    this.noteRequest(piece);
    this.noteFinal(piece);
  }

  /** Applies the trailing partial line after the process has exited. */
  flush(buffer: string): void {
    if (buffer !== '') {
      this.decision = noteDecision(this.decision, this.billing.readStreamLine(buffer));
    }
  }

  /**
   * What the requests sum to whenever the stream carried any: the lines, each model's lines replaced by the CLI's final
   * usage once it came. Otherwise what the final line or the guess says.
   */
  billed(): AttemptUsage {
    const requests = this.tally.requests();
    if (requests.length === 0) {
      return this.finalLine();
    }
    const totals = { tokensIn: 0, tokensOut: 0, usd: 0 };
    for (const request of requests) {
      totals.tokensIn += request.input + request.cacheRead + request.cacheWrite;
      totals.tokensOut += request.output;
      totals.usd += request.usd;
    }
    // Lines the price table cannot price must not turn a cost the CLI reported into $0.
    const unpriced = !this.tally.hasFinal() && requests.some((request) => request.price === null);
    return unpriced && this.fromResult ? { ...totals, usd: this.finalLine().usd } : totals;
  }

  private finalLine(): AttemptUsage {
    const { model, prices } = this.billing;
    if (!this.billedFromStream) {
      return {
        tokensIn: this.guess.tokensIn,
        tokensOut: this.guess.tokensOut,
        usd: priceTokens(model, this.guess.tokensIn, this.guess.tokensOut, prices) ?? 0,
      };
    }
    const totals = this.totals();
    const { prior } = this.billing;
    if (!this.fromResult) {
      return totals;
    }
    return {
      tokensIn: sinceRecorded(totals.tokensIn, prior.tokensIn),
      tokensOut: sinceRecorded(totals.tokensOut, prior.tokensOut),
      usd: sinceRecorded(totals.usd, prior.usd),
    };
  }

  /** The session totals of the last result line, also from a line that reports the visit's own part. Null when there is none. */
  reported(): AttemptUsage | null {
    return this.fromResult ? this.totals() : null;
  }

  private totals(): AttemptUsage {
    const { model, prices } = this.billing;
    const priced = priceTokens(model, this.tokensIn, this.tokensOut, prices, this.cacheRead, this.cacheWrite) ?? 0;
    return {
      tokensIn: this.tokensIn + this.cacheRead + this.cacheWrite,
      tokensOut: this.tokensOut,
      usd: this.reportedUsd ?? priced,
    };
  }

  /** The model already sent a result block that `answered` accepts. */
  decided(answered: ((text: string) => boolean) | undefined): boolean {
    return hasModelDecision(this.decision, answered);
  }

  /** A background task ended after the result line, and the answer has no valid result block. */
  backgroundKilled(answered: ((text: string) => boolean) | undefined): boolean {
    return this.endedAfterResult && answered !== undefined && !answered(this.responseText);
  }

  /** By structure, not wording: only stopped or killed background events, then an empty result. */
  orphanOnly(): boolean {
    return this.resultSeen && this.backgroundEnded && !this.contentBeforeResult && this.responseText.trim() === '';
  }

  answer(): string {
    return this.responseText;
  }

  private noteRequest(piece: StreamPiece): void {
    const request = piece.request ? this.ledger.add(piece.request) : null;
    if (request) {
      this.tally.line(request);
      this.onRequest?.(request, this.billing.idPrefix ?? '');
    }
  }

  /** Takes the final usage of the line, when it reported one, in place of the lines of its models counted so far. */
  private noteFinal(piece: StreamPiece): void {
    const final = this.finals.get(piece);
    if (!final) {
      return;
    }
    const { model, prices, idPrefix, prior } = this.billing;
    this.tally.final(priceFinal(final, prices, model, idPrefix ?? '', prior));
    this.onFinal?.(this.tally.finalRequests(), idPrefix ?? '');
  }

  private noteBeforeResult(piece: StreamPiece): void {
    if (this.resultSeen || piece.result) {
      return;
    }
    if (piece.backgroundEvent === 'ended') {
      this.backgroundEnded = true;
    } else if (piece.backgroundEvent === 'other' || piece.guessKind !== 'none' || piece.text !== null) {
      this.contentBeforeResult = true;
    }
  }

  /** A result line holds the session's totals, or the visit's own usage when it reports that apart. A turn that reports its own usage is always its own. */
  private noteResultUsage(piece: StreamPiece): void {
    if (!piece.result || piece.addUsage) {
      return;
    }
    this.fromResult ||= piece.tokensIn !== null || piece.tokensOut !== null || piece.reportedUsd !== null;
  }

  private add(current: number, next: number | null, addUsage: boolean): number {
    if (next === null) {
      return current;
    }
    this.billedFromStream = true;
    return addUsage ? current + next : next;
  }
}
