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

/** The refs a repository's committed config is read at, the first that gives one wins. */
const CONFIG_REFS = [...DEFAULT_BRANCHES.map(originRef), 'HEAD'];

/**
 * The files that the `docs` list of a repository's committed .swarmloop.json names. Such a file ties no tasks (see
 * `sharedFiles`). The list is read from the checkout as it is, with no fetch; a repository that cannot be read adds nothing.
 */
@Injectable()
export class RepositoryDocs {
  private readonly logger = new Logger(RepositoryDocs.name);

  constructor(
    private readonly config: AppConfig,
    private readonly documents: DocumentRepository,
  ) {}

  /** The union of the docs lists of the named repositories. */
  async of(repositories: readonly string[]): Promise<string[]> {
    const lists = await Promise.all(repositories.map((name) => this.listOf(name)));
    return [...new Set(lists.flat())];
  }

  /** The union of the docs lists of the repositories in the run's `repos` document; none when it is missing or empty. */
  async ofRun(runKey: string): Promise<string[]> {
    const body = await this.documents.latestBody(runKey, ARTIFACTS.repos.kind);
    return body?.trim() ? this.of(repoNames(body)) : [];
  }

  private async listOf(name: string): Promise<string[]> {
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
