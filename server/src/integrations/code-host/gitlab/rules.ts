import type { CodeHostRules } from '../calls/host-rules';

export const gitlabRules = {
  name: 'gitlab' as const,
  label: 'GitLab',
  mergeRequestTemplates: ['.gitlab/merge_request_templates/Default.md'],
  pushRejection(lines: string[]): string | undefined {
    return lines.find((line) => line.includes('remote rejected') || line.startsWith('remote: GitLab'));
  },
} satisfies CodeHostRules;
