import type { SandboxMount } from '../../../core/files/sandbox-mount';
import { repositoryScreens, type RepositoryScreens } from '../../../environment/screens/repository-screens';

/** The screens of each mounted repository, as its screens version gives them; null for a repository without screens. */
export function readScreensOf(mounts: SandboxMount[]): Promise<(RepositoryScreens | null)[]> {
  return Promise.all(mounts.map((mount) => repositoryScreens(mount.hostPath)));
}

/** The names of the pages that the screens read for the mounts give, once each; none for a project without screens. */
export function pageNamesIn(reads: (RepositoryScreens | null)[]): string[] {
  return [...new Set(reads.flatMap((read) => read?.pages ?? []))];
}

/** The names of the pages of every mounted repository's screens, as the tree each repository has them; none without screens. */
export async function pageNamesOf(mounts: SandboxMount[]): Promise<string[]> {
  return pageNamesIn(await readScreensOf(mounts));
}
