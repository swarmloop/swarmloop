import { createIssueTracker } from './issue-tracker/issue-tracker.registry';
import { byName as createRequirementsSource } from './requirements-source/requirements-source.registry';

describe('provider factory', () => {
  const tracker = { label: 'Jira', fetch: jest.fn(), ticketKeys: jest.fn() };
  const agent = { write: jest.fn() };
  const direct = { write: jest.fn() };

  it('rejects an unknown issue tracker', () => {
    expect(() => createIssueTracker('github', new Map([['jira', tracker]]))).toThrow(
      /ISSUE_TRACKER has unknown value github/,
    );
  });

  it('rejects an unknown requirements source', () => {
    expect(() => createRequirementsSource('other', { agent, direct })).toThrow(
      /REQUIREMENTS_VIA has unknown value other/,
    );
  });

  it('returns the jira tracker and the direct source', () => {
    expect(createIssueTracker('jira', new Map([['jira', tracker]]))).toBe(tracker);
    expect(createRequirementsSource('direct', { agent, direct })).toBe(direct);
  });
});
