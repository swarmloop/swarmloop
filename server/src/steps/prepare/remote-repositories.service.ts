import { existsSync } from 'fs';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConnectionsService } from '../../auth/connections/connections.service';
import { AppConfig } from '../../config/env/env';
import { assertRepoAllowed, isProjectName, repoAllowed } from '../../config/agents/checkout-path';
import { repositoryPick } from '../../config/agents/repository-pick';
import type {
  CreateRepositoryBody,
  RemoteEntry,
  RemoteListView,
  RemoteRepository,
  RepositoryOwner,
} from '../../contract/api';
import { Clock } from '../../core/clock';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { git, gitDetail } from '../../git/git';
import { withGitHostRetries } from '../../git/host-retry';
import { CheckoutRepository } from '../../history/accounts/checkout.repository';
import { RemoteListsRepository } from '../../history/catalogs/remote-lists.repository';
import { refreshDue } from '../../history/catalogs/refresh-due';
import { codeHostAdapter, codeHostAdapters } from '../../integrations/code-host/adapters';
import { CodeHostRegistry, type CodeHostName } from '../../integrations/code-host/code-host.registry';
import type { RunHosts } from '../../integrations/code-host/run-hosts';
import { LiveWatches } from '../../live/watch-registry';
import { CheckoutPlacement } from './checkout-placement';
import { entryOf, named, readHost } from './remote-entries';
import { RemoteWrites } from './remote-writes';

/** What one host adds to a person's remote list. */
export interface HostSlice {
  host: string;
  repositories: RemoteEntry[];
  owners: RepositoryOwner[];
  /** The stored failure of the host's last try, named by the host's label; null when none. */
  error: string | null;
  /** True while a Refresh of this person's list on this host is pending. */
  loading: boolean;
}

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * The repositories of the connected code hosts, and the clone and create that put them under the checkouts root.
 * A repository is picked by owner and name; its folder is its bare name, or `<name>-<owner>` when another remote holds that.
 */
@Injectable()
export class RemoteRepositories {
  private readonly logger = new Logger(RemoteRepositories.name);
  private readonly writes = new RemoteWrites();
  private readonly placement: CheckoutPlacement;

  constructor(
    private readonly config: AppConfig,
    private readonly clock: Clock,
    private readonly hosts: CodeHostRegistry,
    private readonly checkouts: CheckoutRepository,
    private readonly lists: RemoteListsRepository,
    @Optional() private readonly connections?: ConnectionsService,
    @Optional() private readonly watches?: LiveWatches,
  ) {
    this.placement = new CheckoutPlacement(config, hosts, checkouts);
  }

  /** The list from the stored rows of this person's hosts. It never calls a host or git; a host with no row adds nothing. */
  async cachedList(actor: string | null): Promise<RemoteListView> {
    const slices: HostSlice[] = [];
    for (const host of await this.configuredHosts(actor)) {
      slices.push(await this.hostSlice(actor, host));
    }
    return this.listOf(slices);
  }

  /** The hosts the person has a token for, in the order the registry names them. It reads no row. */
  async configuredHosts(actor: string | null): Promise<CodeHostName[]> {
    return this.configured(await this.hosts.forRun(actor));
  }

  /** What one host adds to the person's list. It reads only that host's stored row; a host with no row adds nothing. */
  async hostSlice(actor: string | null, host: CodeHostName): Promise<HostSlice> {
    const row = await this.lists.find(await this.rowLogin(actor, host), host);
    const allowedNames = this.config.env.SWARMLOOP_REPOS;
    const repositories: RemoteEntry[] = [];
    for (const repository of row ? (JSON.parse(row.repositories) as RemoteRepository[]) : []) {
      // A name the checkouts root would not list as a project cannot be cloned into it.
      if (!isProjectName(repository.name)) {
        continue;
      }
      const placed = await this.placement.place(repository);
      if (repoAllowed(allowedNames, 'folder' in placed ? placed.folder : repository.name)) {
        repositories.push(entryOf(repository, placed));
      }
    }
    return {
      host,
      repositories,
      owners: row ? (JSON.parse(row.owners) as RepositoryOwner[]) : [],
      error:
        row && row.failure !== null
          ? `${codeHostAdapter(host)?.label ?? host}: ${row.failure} (tried at ${row.triedAt ?? 'an unknown time'})`
          : null,
      loading: this.writes.has(actor ?? '', host),
    };
  }

  /** The list the slices of the configured hosts make; the missing-token answer when no host is configured. */
  listOf(slices: readonly HostSlice[]): RemoteListView {
    if (slices.length === 0) {
      return this.noToken();
    }
    const errors = slices.flatMap((slice) => (slice.error === null ? [] : [slice.error]));
    return {
      repositories: slices.flatMap((slice) => slice.repositories),
      owners: slices.flatMap((slice) => slice.owners),
      reason: null,
      allowedNames: this.config.env.SWARMLOOP_REPOS,
      loading: slices.some((slice) => slice.loading),
      error: errors.length > 0 ? errors.join('; ') : null,
    };
  }

  /** Marks each configured host of the person as being refreshed, and returns the hosts that were not already being refreshed. */
  async markPending(actor: string | null): Promise<CodeHostName[]> {
    const names = (await this.configuredHosts(actor)).filter((name) => !this.writes.has(actor ?? '', name));
    for (const name of names) {
      this.writes.mark(actor ?? '', name);
    }
    await this.told(names);
    return names;
  }

  async clearPending(actor: string | null, host: CodeHostName): Promise<void> {
    this.writes.clear(actor ?? '', host);
    await this.told([host]);
  }

  /** Reads one host again and stores the list in the person's row, or the failure, which is thrown on. */
  async refresh(actor: string | null, host: CodeHostName): Promise<void> {
    try {
      await this.refreshRow(actor, host, await this.rowLogin(actor, host));
    } finally {
      await this.clearPending(actor, host);
    }
  }

  /**
   * The daily refresh: for each code host, the server's own row when its token is set, and the row of each connected
   * login whose last try is a day old or more. A failure is stored and the next row goes on.
   */
  async refreshDue(): Promise<void> {
    for (const host of this.hosts.names) {
      if (this.hosts.credentials(host).token.trim() !== '') {
        await this.refreshRowWhenDue(null, host, '');
      }
      for (const login of (await this.connections?.loginsOn(host)) ?? []) {
        await this.refreshRowWhenDue(login, host, login);
      }
    }
  }

  /** True when the value, an `owner/name` or a bare name, is a repository of a connected host. */
  async offers(value: string, actor: string | null = null): Promise<boolean> {
    return named((await this.cachedList(actor)).repositories, value).length > 0;
  }

  /** True when a folder of that name is under the checkouts root. A name that cannot be a project or a missing root is left for prepare to report. */
  hasFolder(name: string): boolean {
    if (!isProjectName(name)) {
      return true;
    }
    try {
      return existsSync(this.placement.folder(name));
    } catch (error) {
      if (error instanceof SwarmloopError) {
        return true;
      }
      throw error;
    }
  }

  /**
   * Clones a repository of a connected host, named by `owner/name` or by a bare name no other repository shares, and returns its folder.
   * One that is already cloned is left alone.
   */
  async clone(value: string, actor: string | null): Promise<string> {
    if (repositoryPick(value) === null) {
      assertRepoAllowed(this.config.env.SWARMLOOP_REPOS, value);
    }
    const listed = await this.cachedList(actor);
    if (listed.reason) {
      throw new SwarmloopError(
        `${listed.reason}: Connect ${codeHostAdapters()
          .map((adapter) => adapter.label)
          .join(' or ')}, or set a token in .env`,
      );
    }
    const matches = named(listed.repositories, value);
    const [repository] = matches;
    if (!repository) {
      throw new SwarmloopError(`${value} is not a repository of the connected code hosts`);
    }
    if (matches.length > 1) {
      const owners = matches.map((match) => `${match.owner}/${match.name}`).join(', ');
      throw new SwarmloopError(`${value} matches several repositories: ${owners}`);
    }
    const placed = await this.placement.place(repository);
    if ('blocked' in placed) {
      throw new SwarmloopError(placed.blocked);
    }
    assertRepoAllowed(this.config.env.SWARMLOOP_REPOS, placed.folder);
    if (!placed.cloned) {
      await this.cloneInto(await this.hosts.forRun(actor, repository.host), repository, placed.folder, actor);
    }
    return placed.folder;
  }

  async create(body: CreateRepositoryBody, actor: string | null): Promise<RemoteEntry> {
    const name = body.name.trim();
    if (!isProjectName(name)) {
      throw new SwarmloopError('checkout name is invalid');
    }
    assertRepoAllowed(this.config.env.SWARMLOOP_REPOS, name);
    if (!this.hosts.has(body.host)) {
      throw new SwarmloopError('code host is missing');
    }
    const hosts = await this.hosts.forRun(actor, body.host);
    hosts.requiredCredentials(body.host);
    if (this.hasFolder(name)) {
      throw new SwarmloopError(`${name} already exists as a folder`);
    }
    const login = await this.rowLogin(actor, body.host);
    const stored = await this.lists.find(login, body.host);
    if (!stored) {
      throw new SwarmloopError(`The owners of ${body.host} are not listed yet: press Refresh, then create again`);
    }
    const owner = (JSON.parse(stored.owners) as RepositoryOwner[]).find((item) => item.login === body.owner);
    if (!owner) {
      throw new SwarmloopError(`${body.owner} cannot create repositories`);
    }
    const { repository } = await hosts
      .byName(body.host)
      .createRepository({ owner, name, isPublic: body.public === true });
    await this.writes.serial(login, body.host, () => this.lists.addRepository(login, body.host, repository));
    await this.told([body.host]);
    if (actor && codeHostAdapter(repository.host)?.ownerFromActor === true) {
      await this.connections?.addRepository(actor, `${repository.owner}/${repository.name}`);
    }
    this.logger.log(`${actor ?? 'nobody'} created ${repository.owner}/${repository.name} on ${repository.host}`);
    await this.cloneInto(hosts, repository, name, actor);
    return { ...repository, cloned: true };
  }

  private async cloneInto(
    hosts: RunHosts,
    repository: RemoteRepository,
    folder: string,
    actor: string | null,
  ): Promise<void> {
    const host = hosts.byName(repository.host);
    const project = `${repository.owner}/${repository.name}`;
    const url = host.cloneUrl(project);
    try {
      await withGitHostRetries(
        url,
        this.clock,
        () => git(['clone', url, this.placement.folder(folder)], host.cloneEnv()),
        () => host.readDefaultHead(project),
        host.selected().token,
      );
    } catch (error) {
      if (error instanceof SwarmloopError) {
        throw error;
      }
      throw new SwarmloopError(`clone of ${project} failed: ${gitDetail(error)}`);
    }
    await this.checkouts.saveCheckout(folder, '', url);
    this.logger.log(`${actor ?? 'nobody'} cloned ${project} from ${repository.host}`);
  }

  private configured(hosts: RunHosts): CodeHostName[] {
    return hosts.names.filter((name) => hosts.credentials(name).token.trim() !== '');
  }

  private missingToken(): string {
    return `${this.hosts.names.map((name) => this.hosts.credentials(name).tokenKey).join(' or ')} is missing`;
  }

  /** A person's row on a host: their login's row when they are connected there, else the server's own token's row (login ''). */
  private async rowLogin(actor: string | null, host: string): Promise<string> {
    if (!actor || !this.connections) {
      return '';
    }
    return (await this.connections.health(host, actor)) === null ? '' : actor;
  }

  private async refreshRowWhenDue(actor: string | null, host: CodeHostName, login: string): Promise<void> {
    if (!refreshDue((await this.lists.find(login, host))?.triedAt ?? null, this.clock.now())) {
      return;
    }
    try {
      await this.refreshRow(actor, host, login);
    } catch (error) {
      this.logger.warn(
        `the daily refresh of ${host} for ${login || 'the server token'} failed: ${errorMessage(error)}`,
      );
    }
  }

  /** Reads the host with the person's token and stores the list or the failure in the row, one write after another. */
  private async refreshRow(actor: string | null, host: CodeHostName, login: string): Promise<void> {
    try {
      const hosts = await this.hosts.forRun(actor, host);
      const read = await readHost(hosts.byName(host));
      const list = { repositories: JSON.stringify(read.repositories), owners: JSON.stringify(read.owners) };
      await this.writes.serial(login, host, () => this.lists.saveList(login, host, list, this.clock.iso()));
      await this.told([host]);
    } catch (error) {
      await this.writes.serial(login, host, () =>
        this.lists.saveFailure(login, host, errorMessage(error), this.clock.iso()),
      );
      await this.told([host]);
      throw error;
    }
  }

  /** Tells the watchers of the remote list which hosts a write changed. */
  private async told(hosts: readonly string[]): Promise<void> {
    await this.watches?.refresh('remote', undefined, [{ kind: 'items', ids: hosts }]);
  }

  private noToken(): RemoteListView {
    return {
      repositories: [],
      owners: [],
      reason: this.missingToken(),
      allowedNames: this.config.env.SWARMLOOP_REPOS,
      loading: false,
      error: null,
    };
  }
}
