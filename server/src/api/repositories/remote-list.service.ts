import { Injectable } from '@nestjs/common';
import type { CreateRepositoryBody, RemoteListView } from '../../contract/api';
import type { CommandAccepted } from '../../contract/commands/command';
import { CommandService } from '../../pipeline/commands/command.service';
import { codeHostAdapters } from '../../integrations/code-host/adapters';
import { RemoteRepositories, type HostSlice } from '../../steps/prepare/remote-repositories.service';
import { remoteEntryKey, remoteOwnerKey, type RemoteListPart, type RemoteListRest } from '../../contract/views/live';
import { listPartOf, viewPartOf } from '../../contract/views/live-parts';
import { namedItems, type WatchChange } from '../../live/change';
import { LiveWatches, type WatchResult } from '../../live/watch-registry';
import { acceptCommand } from '../run-commands/run-command-dispatch';

/** What a call of the remote watch keeps: the slice of each configured host and the list they make. */
interface Held {
  slices: HostSlice[];
  view: RemoteListView;
}

const restOf = (view: RemoteListView): RemoteListRest => ({
  reason: view.reason,
  allowedNames: view.allowedNames,
  loading: view.loading,
  error: view.error,
});

/** A list as a whole, the part a first answer and a socket that joins get. */
const wholeOf = (view: RemoteListView): RemoteListPart => ({
  repositories: { items: view.repositories },
  owners: { items: view.owners },
  rest: { view: restOf(view) },
});

/** The remote list from the table, and the commands of no run that refresh it and create a repository. */
@Injectable()
export class RemoteListService {
  constructor(
    private readonly remote: RemoteRepositories,
    private readonly commands: CommandService,
    watches: LiveWatches,
  ) {
    watches.define('remote', {
      first: async (_query, login) => {
        const slices: HostSlice[] = [];
        for (const host of await this.remote.configuredHosts(login)) {
          slices.push(await this.remote.hostSlice(login, host));
        }
        const view = this.remote.listOf(slices);
        return { part: wholeOf(view), state: { slices, view } satisfies Held };
      },
      next: (_query, login, state, changes) => this.next(login, state as Held, changes),
      whole: (state) => wholeOf((state as Held).view),
      perLogin: true,
    });
  }

  /** Answers the stored list at once. It sends no command and calls no host. */
  view(actor: string | null): Promise<RemoteListView> {
    return this.remote.cachedList(actor);
  }

  /** Lists each host of the person now: one remote-refresh command per host, then the stored list with its pending marks. */
  async refresh(actor: string | null): Promise<RemoteListView> {
    const hosts = await this.remote.markPending(actor);
    for (const [index, host] of hosts.entries()) {
      try {
        await acceptCommand(this.commands, 'remote-refresh', this.scope(actor), { host }, undefined, actor);
      } catch (error) {
        // The failed host and the hosts not sent yet have no command to end their mark.
        for (const unsent of hosts.slice(index)) {
          await this.remote.clearPending(actor, unsent);
        }
        throw error;
      }
    }
    return this.remote.cachedList(actor);
  }

  create(
    body: Partial<CreateRepositoryBody>,
    idempotencyKey: string | undefined,
    actor: string | null,
  ): Promise<CommandAccepted> {
    const checked: CreateRepositoryBody = {
      host: body.host ?? codeHostAdapters().find((adapter) => adapter.createsByDefault)?.name ?? '',
      owner: body.owner ?? '',
      name: body.name ?? '',
      public: body.public,
    };
    return acceptCommand(this.commands, 'create-repository', this.scope(actor), { ...checked }, idempotencyKey, actor);
  }

  /** Reads again only the hosts the changes name, keeps the slices of the others, and sends what differs from the held list. */
  private async next(login: string | null, held: Held, changes: readonly WatchChange[]): Promise<WatchResult | null> {
    const named = namedItems(changes);
    const kept = new Map(held.slices.map((slice) => [slice.host, slice]));
    const slices: HostSlice[] = [];
    for (const host of await this.remote.configuredHosts(login)) {
      const slice = kept.get(host);
      slices.push(slice && !named.has(host) ? slice : await this.remote.hostSlice(login, host));
    }
    const view = this.remote.listOf(slices);
    const repositories = listPartOf(held.view.repositories, view.repositories, remoteEntryKey);
    const owners = listPartOf(held.view.owners, view.owners, remoteOwnerKey);
    const rest = viewPartOf(restOf(held.view), restOf(view));
    if (!repositories && !owners && !rest) {
      return null;
    }
    const part: RemoteListPart = {
      ...(repositories && { repositories }),
      ...(owners && { owners }),
      ...(rest && { rest }),
    };
    return { part, state: { slices, view } satisfies Held };
  }

  private scope(actor: string | null): string {
    return `repositories:${actor ?? ''}`;
  }
}
