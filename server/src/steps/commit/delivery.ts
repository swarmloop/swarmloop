import type { DeliveryEntry } from '../../contract/documents/delivery';
import type { RebasedPublisher } from '../shared/publishing/rebased-publisher';
import type { Tree } from './git';

/**
 * What the run delivers of each repository, in the order of `repos`: `publishing` for a written tree with work of its
 * own, `read` for the rest. A read-only repository has no tree here, so it is `read` whatever its scratch copy holds.
 * `hasOwnWork` is the one place that decides it for a written repository; the merge request step marks a repository published.
 */
export async function deliveryEntries(
  publisher: RebasedPublisher,
  repos: string[],
  trees: Tree[],
  named: string | null,
): Promise<DeliveryEntry[]> {
  const entries: DeliveryEntry[] = [];
  for (const repo of repos) {
    const tree = trees.find((item) => item.repo === repo);
    const publishing = tree !== undefined && (await publisher.hasOwnWork(tree, named));
    entries.push({ repo, state: publishing ? 'publishing' : 'read' });
  }
  return entries;
}
