import type { DeliveryEntry } from '../../contract/documents/delivery';
import type { DocumentRepository } from '../../history/documents/document.repository';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import { parseDelivery } from '../../steps/contract/delivery-list';

/** The delivery list a stored body holds. Null for a blank or missing body: a run made before the list existed, read it with `deliveryOf`. */
export function parsedDelivery(body: string | null | undefined): DeliveryEntry[] | null {
  return body?.trim() ? parseDelivery(body) : null;
}

/** The delivery list stored for a run, for a reader outside the steps. Null for a run made before the list existed: read it with `deliveryOf`. */
export async function storedDelivery(documents: DocumentRepository, key: string): Promise<DeliveryEntry[] | null> {
  return parsedDelivery(await documents.latestBody(key, ARTIFACTS.delivery.kind));
}
