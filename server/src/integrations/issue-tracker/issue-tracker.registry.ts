import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { existsSync, readdirSync } from 'fs';
import { join } from 'path';
import { registerSecretSource } from '../../core/files/secret-sources';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { JiraIssueTracker } from './jira/issue-tracker';
import type { Connection } from '../connection';
import { IssueTracker, type IssueTrackerAdapter } from './issue-tracker';

let loaded: readonly IssueTrackerAdapter[] | undefined;

/** The adapters of every tracker folder next to this file, by name. Found on the first call and kept. */
export function issueTrackerAdapters(): readonly IssueTrackerAdapter[] {
  loaded ??= readdirSync(__dirname, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .filter((entry) => ['index.ts', 'index.js'].some((file) => existsSync(join(__dirname, entry.name, file))))
    .map((entry) => (require(join(__dirname, entry.name, 'index')) as { adapter: IssueTrackerAdapter }).adapter)
    .sort((a, b) => a.name.localeCompare(b.name));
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

export function createIssueTracker(value: string, jira: IssueTracker): IssueTracker {
  if (value === 'jira') {
    return jira;
  }
  throw new SwarmloopError(`ISSUE_TRACKER has unknown value ${value}`);
}

@Injectable()
export class IssueTrackerRegistry implements OnModuleInit, OnModuleDestroy {
  static readonly names = ['jira'] as const;

  private unregisterSecrets: (() => void) | undefined;

  constructor(private readonly jira: JiraIssueTracker) {}

  onModuleInit(): void {
    this.unregisterSecrets = registerSecretSource(() =>
      this.trackers().flatMap((tracker) => tracker.secrets?.() ?? []),
    );
  }

  onModuleDestroy(): void {
    this.unregisterSecrets?.();
  }

  byName(name: string): IssueTracker {
    return createIssueTracker(name, this.jira);
  }

  /** How a person connects each tracker that offers a connection. */
  connections(): Connection[] {
    return this.trackers().flatMap((tracker) => (tracker.connection ? [tracker.connection] : []));
  }

  private trackers(): IssueTracker[] {
    return [this.jira];
  }
}
