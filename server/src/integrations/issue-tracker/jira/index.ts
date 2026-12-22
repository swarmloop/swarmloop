import type { IssueTrackerAdapter } from '../issue-tracker';
import { jiraIssueKey } from './url';

export const adapter: IssueTrackerAdapter = {
  name: 'jira',
  label: 'Jira',
  baseKey: 'JIRA_BASE_URL',
  envKeys: ['JIRA_BASE_URL', 'JIRA_EMAIL', 'JIRA_API_TOKEN', 'JIRA_PROJECTS'],
  issueKey: jiraIssueKey,
};
