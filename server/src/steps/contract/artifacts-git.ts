import { formatLearned, parseLearned, type LearnedRules } from '../../git/naming/learned-rules';
import { artifact, firstLine, type Artifact } from './artifact';

/** The kinds of a run's git names and the rules a refused name teaches; `ARTIFACTS` spreads them. */
export const GIT_ARTIFACTS = {
  // The git rules a run learned, kept with the run until a commit holds them; every name of the run reads them.
  learnedGitRules: artifact('learned_git_rules', {
    writers: ['implement', 'implement-improve'],
    readers: ['branch', 'implement', 'implement-improve', 'checks', 'commit', 'merge-request', 'pipeline'],
    codec: { parse: parseLearned, format: formatLearned },
    summarize: (record: LearnedRules) => `git rules learned: ${Object.keys(record.rules).join(', ')}`,
  }),
  // The branch name of each repository, stored by the branch step (which declares it when it writes it); every later step reads it.
  branchNames: artifact('branch_names', {
    writers: [],
    external: true,
    readers: ['implement', 'implement-improve', 'commit', 'merge-request', 'pipeline'],
    summarize: firstLine,
  }),
  // What a host said when it refused a push or a title, and the refused name; the implement step answers it once.
  gitRefusal: artifact('git_refusal', {
    writers: [],
    external: true,
    readers: ['implement'],
    summarize: firstLine,
  }),
  // The git rules the agent learned and the server could not write into the repository; the merge request ends with them.
  gitRulesNote: artifact('git_rules_note', {
    writers: ['implement', 'implement-improve'],
    readers: ['merge-request'],
    summarize: firstLine,
  }),
} as const satisfies Record<string, Artifact<unknown>>;
