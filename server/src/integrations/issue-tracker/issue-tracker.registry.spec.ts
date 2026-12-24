import { AppConfig } from '../../config/env/env';
import { testEnv } from '../../config/env/env.spec-helpers';
import { SystemClock } from '../../core/clock';
import type { LinkedPagesService } from '../linked-pages/linked-pages';
import { IssueTrackerRegistry, issueTrackerAdapters } from './issue-tracker.registry';

function registry(): IssueTrackerRegistry {
  return new IssueTrackerRegistry(new AppConfig(testEnv()), {} as LinkedPagesService, new SystemClock());
}

describe('IssueTrackerRegistry', () => {
  it('builds a tracker for each adapter folder, by the folder adapter name', () => {
    const names = issueTrackerAdapters().map((adapter) => adapter.name);

    expect(names).toContain('jira');
    for (const adapter of issueTrackerAdapters()) {
      expect(registry().byName(adapter.name).label).toBe(adapter.label);
    }
    expect(registry().byName('jira').label).toBe('Jira');
  });

  it('refuses a name no adapter folder has', () => {
    expect(() => registry().byName('github')).toThrow(/ISSUE_TRACKER has unknown value github/);
  });

  it('lists the connection of each tracker that offers one', () => {
    expect(
      registry()
        .connections()
        .map((connection) => connection.id),
    ).toEqual(['jira']);
  });
});
