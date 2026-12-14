import { Controller, Get, NotFoundException, Param, ServiceUnavailableException } from '@nestjs/common';
import Joi from 'joi';
import { Actor } from '../../auth/guard/actor.decorator';
import { repoAllowed } from '../../config/agents/checkout-path';
import { AppConfig } from '../../config/env/env';
import type { RepositoryMainView } from '../../contract/views/repository-main';
import { input } from '../../core/input/pipe';
import { CHECKOUT_NAME } from '../../core/files/checkout-name';
import { FetchFailed, isHostOutage, SwarmloopError } from '../../core/errors/swarmloop-error';
import { RepositoryHost } from '../../steps/shared/git-work/repository-host';

@Controller('repositories')
export class RepositoriesController {
  constructor(
    private readonly host: RepositoryHost,
    private readonly config: AppConfig,
  ) {}

  @Get(':name/main')
  async main(
    @Actor() actor: string | null,
    @Param('name', input(Joi.string().min(1))) name: string,
  ): Promise<RepositoryMainView> {
    if (!CHECKOUT_NAME.test(name) || !repoAllowed(this.config.env.SWARMLOOP_REPOS, name)) {
      throw new NotFoundException(`${name} is not a repository of this server`);
    }
    try {
      return await this.host.main(name, actor);
    } catch (error) {
      if (isHostOutage(error)) throw new ServiceUnavailableException(error.message);
      if (error instanceof SwarmloopError && !(error instanceof FetchFailed)) {
        throw new NotFoundException(error.message);
      }
      throw error;
    }
  }
}
