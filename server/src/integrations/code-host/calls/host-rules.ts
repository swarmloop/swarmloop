/** What the core knows of a host without an instance: its name and how it words a refused push. */
export interface CodeHostRules {
  readonly name: string;
  readonly label: string;
  /** Paths of the repository's merge request template, in the order the host reads them. */
  readonly mergeRequestTemplates: readonly string[];
  /** The line of a git error that explains a refused push. */
  pushRejection(lines: string[]): string | undefined;
  /** Whether the line refuses the push because a commit's author or committer address is not allowed: the address when the line names one. Undefined for any other refusal. */
  authorRefusal(line: string): { address: string | null } | undefined;
}

/** The generic rule: the first line where the remote rejected the push. */
export function remotePushRejection(lines: string[]): string | undefined {
  return lines.find((line) => line.includes('remote rejected'));
}
