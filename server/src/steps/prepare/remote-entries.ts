import { repositoryPick } from '../../config/agents/repository-pick';
import type { RemoteEntry, RemoteRepository, RepositoryOwner } from '../../contract/api';
import type { CodeHost } from '../../integrations/code-host/code-host';
import type { Placement } from './checkout-placement';

const MAX_PAGES = 20;

/** What one host lists for one person's token. */
export interface HostList {
  repositories: RemoteRepository[];
  owners: RepositoryOwner[];
}

/** The listed repositories a value names: `owner/name` by its label, a bare name by its name. */
export function named(repositories: RemoteEntry[], value: string): RemoteEntry[] {
  if (repositoryPick(value) === null) {
    return repositories.filter((repository) => repository.name === value);
  }
  return repositories.filter(
    (repository) => `${repository.owner}/${repository.name}`.toLowerCase() === value.toLowerCase(),
  );
}

/** The listed form of a repository in the place it was given. */
export function entryOf(repository: RemoteRepository, placed: Placement): RemoteEntry {
  return 'blocked' in placed
    ? { ...repository, cloned: false, blocked: placed.blocked }
    : { ...repository, cloned: placed.cloned };
}

/** Reads every page of a host's repositories and its owners. */
export async function readHost(host: CodeHost): Promise<HostList> {
  const repositories: RemoteRepository[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const read = await host.listRepositories(page);
    repositories.push(...read.repositories);
    if (!read.more) {
      break;
    }
  }
  const { owners } = await host.listOwners();
  return { repositories, owners };
}
