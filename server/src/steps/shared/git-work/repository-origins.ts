import { existsSync } from 'fs';
import { join, sep } from 'path';
import { Injectable } from '@nestjs/common';
import { CHECKOUT_NAME, resolveCheckoutPath, resolveCheckoutsRoot } from '../../../config/agents/checkout-path';
import { AppConfig } from '../../../config/env/env';
import { SwarmloopError } from '../../../core/errors/swarmloop-error';
import { CheckoutRepository } from '../../../history/accounts/checkout.repository';
import { root } from '../../../history/files/run-paths';
import { remoteProject } from '../../../integrations/code-host/remote-project';

interface RepositoryOrigin {
  origin: string;
  project: string;
}

/** Where a repository of the checkouts root lives on its code host. */
@Injectable()
export class RepositoryOrigins {
  constructor(
    private readonly config: AppConfig,
    private readonly checkouts: CheckoutRepository,
  ) {}

  async of(repo: string): Promise<RepositoryOrigin> {
    if (!CHECKOUT_NAME.test(repo)) {
      throw new SwarmloopError(`${repo} is not a checkout`);
    }
    const checkouts = resolveCheckoutsRoot(root(this.config), this.config.env.CHECKOUTS_ROOT);
    const path = resolveCheckoutPath(root(this.config), this.config.env.CHECKOUTS_ROOT, repo, '');
    if (!path.startsWith(checkouts + sep) || !existsSync(join(path, '.git'))) {
      throw new SwarmloopError(`${repo} is not a checkout`);
    }
    const origin = await this.checkouts.originOf(repo);
    if (!origin) {
      throw new SwarmloopError(`${repo} has no origin`);
    }
    return { origin, project: remoteProject(origin).project };
  }
}
