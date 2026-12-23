import { FetchFailed, PasteNeeded, SwarmloopError } from '../../core/errors/swarmloop-error';
import type { IssueBundle } from './issue-bundle';
import type { IssueTracker } from './issue-tracker';

export abstract class AbstractIssueTracker implements IssueTracker {
  abstract readonly label: string;

  async fetch(key: string, runDir: string, login?: string | null): Promise<{ bundle: IssueBundle }> {
    try {
      const bundle = await this.loadIssue(key, runDir, login);
      return { bundle };
    } catch (error) {
      if (error instanceof PasteNeeded) {
        throw new PasteNeeded(error.url);
      }
      if (error instanceof FetchFailed) {
        throw error;
      }
      if (error instanceof SwarmloopError) {
        throw error;
      }
      const message = error instanceof Error ? error.message : 'issue fetch failed';
      throw new FetchFailed(message);
    }
  }

  abstract ticketKeys(text: string, login?: string | null): Promise<string[]>;

  protected abstract loadIssue(key: string, runDir: string, login?: string | null): Promise<IssueBundle>;
}
