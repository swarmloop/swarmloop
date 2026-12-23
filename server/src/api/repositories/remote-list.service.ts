import { Injectable } from '@nestjs/common';
import type { CreateRepositoryBody, RemoteListView } from '../../contract/api';
import type { CommandAccepted } from '../../contract/commands/command';
import { CommandService } from '../../pipeline/commands/command.service';
import { codeHostAdapters } from '../../integrations/code-host/adapters';
import { RemoteRepositories } from '../../steps/prepare/remote-repositories.service';
import { viewRead } from '../../contract/views/live-parts';
import { LiveWatches } from '../../live/watch-registry';
import { acceptCommand } from '../run-commands/run-command-dispatch';

/** The remote list from the table, and the commands of no run that refresh it and create a repository. */
@Injectable()
export class RemoteListService {
  constructor(
    private readonly remote: RemoteRepositories,
    private readonly commands: CommandService,
    watches: LiveWatches,
  ) {
    const watched = viewRead<unknown, RemoteListView>((_query, login) => this.remote.cachedList(login));
    watches.define('remote', {
      first: (query, login) => watched.first(query, login),
      next: (query, login, state) => watched.next(query, login, state as RemoteListView),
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

  private scope(actor: string | null): string {
    return `repositories:${actor ?? ''}`;
  }
}
