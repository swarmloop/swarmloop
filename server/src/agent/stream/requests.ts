import { type RuntimeName, runtimeFor } from '../../integrations/agent-runtime/agent-runtime.registry';
import type { ModelPrice } from '../limits/limits';
import { FinalTally, priceFinal } from './final-usage';
import { type PricedRequest, RequestLedger } from './request-usage';
import { isLaunchMarker } from './launch-marker';
import { NO_USAGE } from './since-recorded';
import { readStreamLine } from './stream';

/** What a stream file's requests add up to, and whether the CLI's final usage was among them. */
interface StreamedUsage {
  requests: PricedRequest[];
  /** True when a final usage replaced the lines of at least one model. */
  final: boolean;
}

/**
 * The model requests a stream file holds, counted the way the launch counts them as the stream comes in, for a stream
 * nobody read while it ran: one for each message id with its latest usage, each at its own model's price, the lines of
 * each model the CLI's final usage names replaced by it, in the launch that reported it. A final usage that covers the whole chat session is left out:
 * the chat's earlier totals are not known here, so it cannot be taken against them.
 */
export function requestsOfStream(
  raw: string,
  prices: Record<string, ModelPrice>,
  launchModel: string,
  runtime: RuntimeName,
): StreamedUsage {
  const cli = runtimeFor(runtime);
  const ledger = new RequestLedger(prices, launchModel);
  // Each launch of the step starts with its launch marker line; its final usage replaces its own lines only.
  const tallies: FinalTally[] = [];
  let tally = new FinalTally();
  tallies.push(tally);
  for (const line of raw.split('\n')) {
    if (isLaunchMarker(line)) {
      tally = new FinalTally();
      tallies.push(tally);
    }
    const request = readStreamLine(line)?.request;
    const taken = request ? ledger.add(request) : null;
    if (taken) {
      tally.line(taken);
    }
    const final = cli.finalUsage(line);
    if (final && !final.ofSession) {
      tally.final(priceFinal(final, prices, launchModel, '', NO_USAGE));
    }
  }
  return { requests: tallies.flatMap((each) => each.requests()), final: tallies.some((each) => each.hasFinal()) };
}
