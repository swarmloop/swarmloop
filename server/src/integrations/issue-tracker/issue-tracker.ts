import type { PersonalCredentials } from '../../auth/tokens/personal-credentials.service';
import type { AppConfig, IssueTrackerEnv } from '../../config/env/env';
import type { Clock } from '../../core/clock';
import type { Connection } from '../connection';
import type { LinkedPagesService } from '../linked-pages/linked-pages';
import type { IssueBundle } from './issue-bundle';

/** What the app gives a tracker when it builds one: its settings, the pages it follows, the time and a person's own credentials. */
export interface IssueTrackerDeps {
  readonly config: AppConfig;
  readonly linkedPages: LinkedPagesService;
  readonly clock: Clock;
  readonly personal?: PersonalCredentials;
}

/** Everything the core knows of one issue tracker. A tracker is one folder with an index module that exports it as `adapter`. */
export interface IssueTrackerAdapter {
  readonly name: string;
  /** The display name of the tracker. */
  readonly label: string;
  /** The env key of the tracker's base url. */
  readonly baseKey: keyof IssueTrackerEnv;
  /** The env keys the tracker reads, its base url included. */
  readonly envKeys: readonly (keyof IssueTrackerEnv)[];
  /** The key of the ticket a url points at, or null when the url is no ticket of this tracker. */
  issueKey(url: string): string | null;
  /** Builds the tracker of this folder. */
  create(deps: IssueTrackerDeps): IssueTracker;
}

export interface IssueTracker {
  /** The display name of the tracker. */
  readonly label: string;
  /** How a person connects this tracker on the Connections page. */
  readonly connection?: Connection;
  /** Optional so a literal tracker lists none. The secrets this tracker holds. */
  secrets?(): string[];
  /** The ticket keys this tracker recognizes in plain text. Without a configured tracker, none. */
  ticketKeys(text: string, login?: string | null): Promise<string[]>;
  fetch(key: string, runDir: string, login?: string | null): Promise<{ bundle: IssueBundle }>;
}

/** A run id typed as a Jira key keeps that meaning, whatever the text says. */
function isKeyShaped(runId: string): boolean {
  return /^[A-Z][A-Z0-9]+-\d+$/.test(runId);
}

/** The keys a run fetches: the typed run id when it is a key, plus what the tracker finds in the text for that login. */
export async function runKeys(
  tracker: IssueTracker,
  runId: string,
  text: string,
  login?: string | null,
): Promise<string[]> {
  const typed = isKeyShaped(runId) ? [runId] : [];
  return [...new Set([...typed, ...(await tracker.ticketKeys(text, login))])];
}
