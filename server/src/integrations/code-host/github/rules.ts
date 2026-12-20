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
} satisfies CodeHostRules;
