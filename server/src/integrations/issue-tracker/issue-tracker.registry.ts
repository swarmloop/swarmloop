import { Injectable, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PersonalCredentials } from '../../auth/tokens/personal-credentials.service';
import { AppConfig } from '../../config/env/env';
import { Clock } from '../../core/clock';
import { registerSecretSource } from '../../core/files/secret-sources';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { adaptersOfFolders } from '../adapter-folders';
import { LinkedPagesService } from '../linked-pages/linked-pages';
import type { Connection } from '../connection';
import { IssueTracker, type IssueTrackerAdapter } from './issue-tracker';

let loaded: readonly IssueTrackerAdapter[] | undefined;

/** The adapters of every tracker folder next to this file, by name. Found on the first call and kept. */
export function issueTrackerAdapters(): readonly IssueTrackerAdapter[] {
  loaded ??= adaptersOfFolders<IssueTrackerAdapter>(__dirname);
  return loaded;
}

/** The key of the ticket a url points at, from the first tracker that knows the url, or null. */
export function issueKeyOf(url: string): string | null {
  for (const adapter of issueTrackerAdapters()) {
    const key = adapter.issueKey(url);
    if (key) {
      return key;
    }
  }
  return null;
}

/** The tracker of the configured name among the built ones. */
export function createIssueTracker(value: string, trackers: ReadonlyMap<string, IssueTracker>): IssueTracker {
  const tracker = trackers.get(value);
  if (!tracker) {
    throw new SwarmloopError(`ISSUE_TRACKER has unknown value ${value}`);
  }
  return tracker;
}

@Injectable()
export class IssueTrackerRegistry implements OnModuleInit, OnModuleDestroy {
  private unregisterSecrets: (() => void) | undefined;

  private readonly built: ReadonlyMap<string, IssueTracker>;

  constructor(
    config: AppConfig,
    linkedPages: LinkedPagesService,
    clock: Clock,
    @Optional() personal?: PersonalCredentials,
  ) {
    this.built = new Map(
      issueTrackerAdapters().map((adapter) => [adapter.name, adapter.create({ config, linkedPages, clock, personal })]),
    );
  }

  onModuleInit(): void {
    this.unregisterSecrets = registerSecretSource(() =>
      this.trackers().flatMap((tracker) => tracker.secrets?.() ?? []),
    );
  }

  onModuleDestroy(): void {
    this.unregisterSecrets?.();
  }

  byName(name: string): IssueTracker {
    return createIssueTracker(name, this.built);
  }

  /** How a person connects each tracker that offers a connection. */
  connections(): Connection[] {
    return this.trackers().flatMap((tracker) => (tracker.connection ? [tracker.connection] : []));
  }

  private trackers(): IssueTracker[] {
    return [...this.built.values()];
  }
}
