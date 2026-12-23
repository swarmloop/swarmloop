import type { CodeHostRules } from '../calls/host-rules';

/** GitLab's push rules that refuse a commit for its author or committer; each quotes the address once. */
const AUTHOR_WORDS = [
  /You cannot push commits for '([^']+)'/,
  /Author '([^']+)' is not a member of team/,
  /(?:Commit author's|Committer's|Author's) email '([^']+)'/,
];

export const gitlabRules = {
  name: 'gitlab' as const,
  label: 'GitLab',
  mergeRequestTemplates: ['.gitlab/merge_request_templates/Default.md'],
  pushRejection(lines: string[]): string | undefined {
    return lines.find((line) => line.includes('remote rejected') || line.startsWith('remote: GitLab'));
  },
  authorRefusal(line: string): { address: string | null } | undefined {
    if (!line.startsWith('remote: GitLab')) {
      return undefined;
    }
    for (const words of AUTHOR_WORDS) {
      const address = words.exec(line)?.[1];
      if (address) {
        return { address };
      }
    }
    return undefined;
  },
} satisfies CodeHostRules;
