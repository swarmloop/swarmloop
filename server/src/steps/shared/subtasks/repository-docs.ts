import { Injectable, Logger } from '@nestjs/common';
import { resolveCheckoutPath } from '../../../config/agents/checkout-path';
import { AppConfig } from '../../../config/env/env';
import { readEnvironmentConfig } from '../../../environment/project/config';
import { DEFAULT_BRANCHES } from '../../../git/rebase/fetch';
import { originRef } from '../../../git/base-ref';
import { repoNames } from '../../../git/repo-names';
import { root } from '../../../history/files/run-paths';
import { DocumentRepository } from '../../../history/documents/document.repository';
import { ARTIFACTS } from '../../contract/artifacts';
import type { DocsLists } from './file-overlap';

/** The refs a repository's committed config is read at, the first that gives one wins. */
const CONFIG_REFS = [...DEFAULT_BRANCHES.map(originRef), 'HEAD'];

/** The repository names in a `repos` document body; none when there is no body. */
function repoNamesIn(body: string | null | undefined): string[] {
  return body?.trim() ? repoNames(body) : [];
}

/** The repository names in a run's `repos` document; none when the run has no such document. */
export async function runRepoNames(documents: DocumentRepository, runKey: string): Promise<string[]> {
  return repoNamesIn(await documents.latestBody(runKey, ARTIFACTS.repos.kind));
}

/**
 * The files that the `docs` list of a repository's committed .swarmloop.json names. Such a file ties no tasks of that
 * repository (see `sharedFiles`). The list is read from the checkout as it is, with no fetch; a repository that cannot be
 * read gets an empty list.
 */
@Injectable()
export class RepositoryDocs {
  private readonly logger = new Logger(RepositoryDocs.name);

  constructor(
    private readonly config: AppConfig,
    private readonly documents: DocumentRepository,
  ) {}

  /** The docs list of each named repository, one key per name. */
  async of(repositories: readonly string[]): Promise<DocsLists> {
    const entries = await Promise.all(repositories.map(async (name) => [name, await this.listOf(name)] as const));
    return new Map(entries);
  }

  /** The docs lists of the repositories in the run's `repos` document; an empty map when it is missing or empty. */
  async ofRun(runKey: string): Promise<DocsLists> {
    return this.of(await runRepoNames(this.documents, runKey));
  }

  /** The repository names of each run with these keys, read in one query; a run with no `repos` document has none. */
  async namesOfRuns(keys: readonly string[]): Promise<Map<string, string[]>> {
    const bodies = await this.documents.latestBodyOfRuns(keys, ARTIFACTS.repos.kind);
    return new Map(keys.map((key) => [key, repoNamesIn(bodies.get(key))]));
  }

  private async listOf(name: string): Promise<readonly string[]> {
    let reason = 'it has no committed config';
    try {
      const path = resolveCheckoutPath(root(this.config), this.config.env.CHECKOUTS_ROOT, name, '');
      for (const ref of CONFIG_REFS) {
        try {
          const found = await readEnvironmentConfig(path, ref);
          if (found) {
            if (found.docs) return found.docs;
            reason = 'its committed config has no docs list';
            break;
          }
        } catch (error) {
          reason = error instanceof Error ? error.message : String(error);
        }
      }
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error);
    }
    this.logger.warn(`${name} docs list not read: ${reason}`);
    return [];
  }
}
