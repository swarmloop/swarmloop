import type { SandboxMount } from '../../../core/files/sandbox-mount';
import { repositoryScreens } from '../../../environment/screens/repository-screens';

/** The names of the pages of every mounted repository's committed screens, once each; none for a project without screens. */
export async function pageNamesOf(mounts: SandboxMount[]): Promise<string[]> {
  const found = await Promise.all(mounts.map(async (mount) => (await repositoryScreens(mount.hostPath))?.pages ?? []));
  return [...new Set(found.flat())];
}
