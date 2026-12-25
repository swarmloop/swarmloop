import type { DeliveryEntry } from '../../contract/documents/delivery';
import type { DocumentRepository } from '../../history/documents/document.repository';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import { deliveryOf, parseDelivery, toPublish } from '../../steps/contract/delivery-list';

/** The delivery list a stored body holds: null for a blank or missing one, which reads as a run made before the list existed. */
export function parsedDelivery(body: string | null | undefined): DeliveryEntry[] | null {
  return body?.trim() ? parseDelivery(body) : null;
}

/** The delivery list stored for each of the runs, by run id, in one read whatever the number of runs. Null as `parsedDelivery` gives it. */
export async function storedDeliveries(
  documents: DocumentRepository,
  runIds: number[],
): Promise<Map<number, DeliveryEntry[] | null>> {
  const stored = await documents.latestDocuments(runIds, [ARTIFACTS.delivery.kind]);
  const bodies = new Map(stored.map((document) => [document.runId, document.body]));
  return new Map(runIds.map((id) => [id, parsedDelivery(bodies.get(id))]));
}

/** Whether a run with this stored delivery list publishes the repository: a run made before the list existed publishes what it has. */
export function publishesRepository(stored: DeliveryEntry[] | null, repository: string): boolean {
  return toPublish(deliveryOf(stored, [repository])).some((entry) => entry.repo === repository);
}
