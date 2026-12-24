import type { IssueTrackerAdapter } from '../issue-tracker';
import { JiraIssueTracker } from './issue-tracker';
import { jiraRules } from './rules';
import { jiraIssueKey } from './url';

export const adapter: IssueTrackerAdapter = {
  ...jiraRules,
  baseKey: 'JIRA_BASE_URL',
  envKeys: ['JIRA_BASE_URL', 'JIRA_EMAIL', 'JIRA_API_TOKEN', 'JIRA_PROJECTS'],
  issueKey: jiraIssueKey,
  create: (deps) => new JiraIssueTracker(deps.config, deps.linkedPages, deps.clock, deps.personal),
};
