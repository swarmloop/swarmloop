import type { SandboxMount } from '../../core/files/sandbox-mount';
import { changeFingerprint } from '../../git/change-fingerprint';
import type { RunEntity } from '../../history/entities';
import type { DocumentRepository } from '../../history/documents/document.repository';

/** The tree a checks return was written for: the fingerprint of the uncommitted changes of every repository. */
export const CHECKS_TREE = 'checks_tree';

type Documents = Pick<DocumentRepository, 'latestBody' | 'putDocument'>;

/** The fingerprint of the uncommitted changes of every mount, in mount order. */
async function treeOf(mounts: SandboxMount[]): Promise<string> {
  const prints: string[] = [];
  for (const mount of mounts) prints.push(await changeFingerprint(mount.hostPath));
  return prints.join('\n');
}

/** Stores the tree a checks return judged, next to the return, so a later visit that answers it compares with that tree. */
export async function recordReturnTree(documents: Documents, run: RunEntity, mounts: SandboxMount[]): Promise<void> {
  await documents.putDocument(run, CHECKS_TREE, await treeOf(mounts));
}

/** Whether the files are still the ones the last checks return was written for. False when no such tree was stored. */
export async function unchangedSinceReturn(
  documents: Pick<DocumentRepository, 'latestBody'>,
  key: string,
  mounts: SandboxMount[],
): Promise<boolean> {
  const stored = await documents.latestBody(key, CHECKS_TREE);
  return stored !== null && stored === (await treeOf(mounts));
}
