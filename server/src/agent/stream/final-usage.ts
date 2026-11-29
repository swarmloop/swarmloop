import type { ModelPrice } from '../limits/limits';
import type { FinalModelUsage, FinalUsage } from '../../integrations/agent-runtime/runtime-usage';
import { type PricedRequest, priceRequest } from './request-usage';
import type { ChatUsage } from './since-recorded';
import { partOfTotal } from './stream';

/**
 * The usage a CLI reports as final for a launch, one request per model, at the cost the CLI reports for it. A model the
 * CLI reports no cost for is priced at the launch's table. A session total is taken against the chat's `prior`.
 */
export function priceFinal(
  final: FinalUsage,
  prices: Record<string, ModelPrice>,
  launchModel: string,
  idPrefix: string,
  prior: ChatUsage,
): PricedRequest[] {
  return final.models.map((entry) => {
    const model = entry.model ?? launchModel;
    const { input, cacheRead, cacheWrite, output, reportedUsd } = final.ofSession ? sinceChat(entry, prior) : entry;
    const priced = priceRequest(
      {
        messageId: null,
        model,
        parentToolUseId: null,
        input,
        cacheRead,
        cacheWrite,
        cacheWriteSplit: entry.cacheWriteSplit,
        output,
      },
      `${idPrefix}final:${model}`,
      prices,
      launchModel,
    );
    return reportedUsd === null ? priced : { ...priced, usd: reportedUsd };
  });
}

/** One model's session total less what the chat reported before. */
function sinceChat(entry: FinalModelUsage, prior: ChatUsage): FinalModelUsage {
  const prompt = entry.input + entry.cacheRead + entry.cacheWrite;
  const part = partOfTotal(entry, prompt, prior);
  return { ...entry, ...part };
}

function sum(left: PricedRequest, right: PricedRequest): PricedRequest {
  return {
    ...right,
    input: left.input + right.input,
    cacheRead: left.cacheRead + right.cacheRead,
    cacheWrite: left.cacheWrite + right.cacheWrite,
    output: left.output + right.output,
    usd: left.usd + right.usd,
  };
}

/**
 * The requests of one launch as its CLI finally counts them. The lines of the stream give the live figures, one request
 * per message id with its latest usage. A final usage replaces, for each model it names, the lines seen so far; the
 * finals of one launch add up per model, and a line that comes after a final counts on top of it.
 */
export class FinalTally {
  private readonly lines = new Map<string, PricedRequest>();
  private readonly finals = new Map<string, PricedRequest>();

  /** Takes a line's request: a message id counts once, with its latest usage. */
  line(request: PricedRequest): void {
    this.lines.set(request.messageId, request);
  }

  /** Takes the final usage a line reported, one request per model. */
  final(requests: PricedRequest[]): void {
    for (const request of requests) {
      for (const [id, line] of this.lines) {
        if (line.model === request.model) {
          this.lines.delete(id);
        }
      }
      const known = this.finals.get(request.model);
      this.finals.set(request.model, known ? sum(known, request) : request);
    }
  }

  /** The finals so far, one request per model. */
  finalRequests(): PricedRequest[] {
    return [...this.finals.values()];
  }

  /** The summed final of each model, and the line requests no final has replaced. */
  requests(): PricedRequest[] {
    return [...this.finals.values(), ...this.lines.values()];
  }

  hasFinal(): boolean {
    return this.finals.size > 0;
  }
}
