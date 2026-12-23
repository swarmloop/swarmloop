import { remotePushRejection, type CodeHostRules } from '../calls/host-rules';

export const githubRules = {
  name: 'github' as const,
  label: 'GitHub',
  mergeRequestTemplates: [
    '.github/pull_request_template.md',
    '.github/PULL_REQUEST_TEMPLATE.md',
    'pull_request_template.md',
  ],
  pushRejection: remotePushRejection,
  /** GitHub declines a push whose commit carries an address that the account keeps private, and names no address. */
  authorRefusal(line: string): { address: string | null } | undefined {
    return line.includes('push declined due to email privacy restrictions') ? { address: null } : undefined;
  },
} satisfies CodeHostRules;
