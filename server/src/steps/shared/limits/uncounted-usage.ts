import type { PricedRequest } from '../../../agent/stream/request-usage';
import type { ModelPrice } from '../../../history/agent-calls/agent-call';

/** The price row of a request as the log keeps it: the rates its table knows. */
export function loggedPrice(price: PricedRequest['price']): ModelPrice {
  return Object.fromEntries<number>(
    Object.entries(price ?? {}).filter((entry): entry is [string, number] => entry[1] !== null),
  );
}
