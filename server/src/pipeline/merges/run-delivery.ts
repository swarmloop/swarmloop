import type { DeliveryEntry } from '../../contract/documents/delivery';
import { parseDelivery } from '../../steps/contract/delivery-list';

/** The delivery list a stored body holds. Null for a blank or missing body: a run made before the list existed, read it with `deliveryOf`. */
export function parsedDelivery(body: string | null | undefined): DeliveryEntry[] | null {
  return body?.trim() ? parseDelivery(body) : null;
}
