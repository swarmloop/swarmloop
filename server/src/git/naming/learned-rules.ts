import type { GitSection } from '../../environment/image/manifest-types';

/**
 * The git rules a run learned, and the committed `git` section each repository had when it learned them. A rule holds
 * for a repository only while that repository's committed value is still the one it was learned against.
 */
export interface LearnedRules {
  rules: GitSection;
  /** The committed section of each repository whose `.swarmloop.json` took the rules. */
  was: Record<string, GitSection>;
}

/** The body of a learned_git_rules document: one JSON line. */
export function formatLearned(record: LearnedRules): string {
  return `${JSON.stringify(record)}\n`;
}

export function parseLearned(body: string): LearnedRules {
  return JSON.parse(body) as LearnedRules;
}

/**
 * The committed section with the learned rules in force for `repo`, applied in the order they were learned. A rule takes a
 * key only when the repository's committed value is still the one it had when the rule was learned.
 */
export function inForce(committed: GitSection, learned: LearnedRules[], repo: string): GitSection {
  const section: GitSection = { ...committed };
  for (const record of learned) {
    const was = record.was[repo];
    if (!was) {
      continue;
    }
    for (const key of Object.keys(record.rules) as (keyof GitSection)[]) {
      if (committed[key] === was[key] && record.rules[key] !== undefined) {
        section[key] = record.rules[key];
      }
    }
  }
  return section;
}
