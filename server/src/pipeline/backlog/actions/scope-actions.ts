import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import type { BacklogItemsPart } from '../../../contract/backlog/chat';
import type {
  AddRepositoryBody,
  CreateBacklogBody,
  RepositoryAccessBody,
} from '../../../contract/commands/backlog-actions';
import { listGitProjects } from '../../../config/agents/checkout-path';
import { AppConfig } from '../../../config/env/env';
import { Clock } from '../../../core/clock';
import { SwarmloopError } from '../../../core/errors/swarmloop-error';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { root } from '../../../history/files/run-paths';
import { RemoteRepositories } from '../../../steps/prepare/remote-repositories.service';
import { emptyChange } from '../../../live/change';
import { BacklogActionSupport, outcome, type Outcome, type PlannerContext } from './action-support';
import { clonePicked } from '../clones';
import { BacklogQueries } from '../queries';
import { checkRepositories } from '../scheduling/rules';

/** The writes that set what a backlog covers: making it, and adding a repository to its scope. */
@Injectable()
export class BacklogScopeActions {
  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly queries: BacklogQueries,
    private readonly clock: Clock,
    private readonly config: AppConfig,
    private readonly support: BacklogActionSupport,
    private readonly remote: RemoteRepositories,
  ) {}

  /**
   * The picked repositories that are not cloned yet are cloned first, so a backlog stores checkout folders.
   * Adding a repository to a backlog clones its pick the same way.
   */
  async createBacklog(actor: string | null, body: CreateBacklogBody): Promise<BacklogItemsPart> {
    const who = this.support.person(actor);
    const { name, mergeMode } = body;
    const taken = await this.backlogs.storedBacklog(name);
    if (taken?.deleting) {
      throw new ConflictException(`backlog ${name} is still being deleted; use this name once it is gone`);
    }
    if (taken) throw new ConflictException(`backlog ${name} exists`);
    const folders = (await clonePicked(this.remote, actor, body.repositories)) as string[];
    const repositories = checkRepositories(folders, this.checkouts());
    const readOnly = readOnlyFolders(body, folders);
    const change = await this.support.change(undefined, name, async (writers) => {
      const saved = await writers.saveBacklog({
        name,
        owner: who,
        repositories,
        readOnly,
        mergeMode,
        paused: false,
        createdAt: this.clock.iso(),
      });
      await this.support.record(writers, saved.id as number, who, 'create backlog', {
        repositories: repositories.join(', '),
      });
    });
    return outcome<undefined>(this.queries, change);
  }

  async addRepository(actor: string | null, name: string, body: AddRepositoryBody): Promise<BacklogItemsPart> {
    await this.support.owned(actor, name); // refuses another person before anything is cloned
    const [repository] = checkRepositories(await clonePicked(this.remote, actor, [body.repository]), this.checkouts());
    // The clone can take long, so the scope is read after it: a repository added meanwhile is not overwritten.
    const { who, backlog } = await this.support.owned(actor, name);
    if (backlog.repositories.includes(repository)) return this.queries.itemsPart(emptyChange(name));
    const change = await this.support.change(undefined, name, async (writers) => {
      // The write is built on the locked row, so an access change or a pause written meanwhile is kept.
      const current = await this.support.locked(writers, name);
      if (current.repositories.includes(repository)) return;
      const readOnly = body.readOnly ? [...current.readOnly, repository] : current.readOnly;
      await writers.saveBacklog({ ...current, repositories: [...current.repositories, repository], readOnly });
      await this.support.record(writers, current.id as number, who, 'add repository', { repository });
    });
    return outcome<undefined>(this.queries, change);
  }

  /** The owner's change of a repository's access: a repository of the backlog, and a value that differs, writes one change. */
  async setRepositoryAccess<Context extends PlannerContext | undefined = undefined>(
    actor: string | null,
    name: string,
    body: RepositoryAccessBody,
    context?: Context,
  ): Promise<Outcome<Context>> {
    const { who, backlog } = await this.support.owned(actor, name, context);
    const { repository, readOnly } = body;
    if (!backlog.repositories.includes(repository)) {
      throw new BadRequestException(`${repository} is not a repository of ${name}`);
    }
    if (backlog.readOnly.includes(repository) === readOnly) return outcome(this.queries, emptyChange(name), context);
    const change = await this.support.change(context, name, async (writers) => {
      // The write is built on the locked row, so another change written meanwhile is kept, and an equal value writes nothing.
      const current = await this.support.locked(writers, name);
      if (current.readOnly.includes(repository) === readOnly) return;
      const others = current.readOnly.filter((other) => other !== repository);
      await writers.saveBacklog({ ...current, readOnly: readOnly ? [...others, repository] : others });
      await this.support.record(
        writers,
        current.id as number,
        who,
        'set repository access',
        { repository, access: readOnly ? 'read only' : 'written' },
        context,
      );
    });
    return outcome(this.queries, change, context);
  }

  private checkouts(): string[] {
    const { CHECKOUTS_ROOT, SWARMLOOP_REPOS } = this.config.env;
    try {
      return listGitProjects(root(this.config), CHECKOUTS_ROOT, SWARMLOOP_REPOS);
    } catch (error) {
      if (error instanceof SwarmloopError) throw new BadRequestException(error.message);
      throw error;
    }
  }
}

/** The folder of each read-only pick: clonePicked gives one folder per pick in the same order, so a pick's position finds it. */
function readOnlyFolders(body: CreateBacklogBody, folders: string[]): string[] {
  return [...new Set((body.readOnly ?? []).map((name) => folders[body.repositories.indexOf(name)]))];
}
