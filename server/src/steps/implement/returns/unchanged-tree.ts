import type { SandboxMount } from '../../../core/files/sandbox-mount';
import { unchangedSinceReturn } from '../../../environment/checks/return-tree';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import { isChecksReturn } from '../../follow-up';

/**
 * Whether the files are still the ones the checks return was written for, for the answer checks of every visit that
 * answers it: a visit that runs again after a wait, with the fix already in the tree, still compares with the tree of
 * the return. For a return that is not a checks return the answer is always false and no git runs: a code review return
 * and a pipeline return have their own way to be answered without a file change.
 */
export function unchangedSinceChecks(
  documents: Pick<DocumentRepository, 'latestBody'>,
  key: string,
  notes: string | null,
  mounts: SandboxMount[],
): () => Promise<boolean> {
  if (!isChecksReturn(notes)) return () => Promise.resolve(false);
  return () => unchangedSinceReturn(documents, key, mounts);
}
