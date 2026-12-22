/**
 * Checks the repository root against the `root` rule: only the entries the rule allows sit at the root.
 * `files` are the git-tracked and untracked paths; the entry of each is its first path segment.
 * Returns one text per entry that the rule does not allow.
 */
export function rootViolations(files, rule) {
  const entries = new Set(files.map((path) => path.split('/')[0]));
  return [...entries]
    .filter((entry) => !Object.hasOwn(rule.allowed, entry))
    .sort()
    .map((entry) => `${entry}: not allowed at the repository root, put it in the folder of its responsibility`);
}
