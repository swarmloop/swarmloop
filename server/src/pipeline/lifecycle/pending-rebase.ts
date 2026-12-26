import type { DocumentRepository } from '../../history/documents/document.repository';
import type { RunEntity } from '../../history/entities';
import { ARTIFACTS } from '../../steps/contract/artifacts';

/**
 * Queues the move of a run whose step runs: it is taken before the run's next step. The one writer of the pending
 * rebase; it writes only when the note differs from the one stored.
 */
export async function queuePendingRebase(documents: DocumentRepository, run: RunEntity, note: string): Promise<void> {
  if ((await documents.latestBody(run.key, ARTIFACTS.pendingRebase.kind)) !== note) {
    await documents.putDocument(run, ARTIFACTS.pendingRebase.kind, note);
  }
}
