const withoutSlash = (entry: string): string => (entry.endsWith('/') ? entry.slice(0, -1) : entry);

/**
 * Whether two entries of a task's files name overlapping paths: they are equal, or one is a folder above the other at a
 * `/` boundary, with or without a trailing slash (`server/src/agent` covers `server/src/agent/launch/launch.ts`, not
 * `server/src/agents/x.ts`). The one rule the file chain, an epic's part order and the subtask rebase note use; files
 * the docs list of a repository names tie nothing (`sharedFiles`).
 */
export function filesOverlap(left: string, right: string): boolean {
  const [a, b] = [withoutSlash(left), withoutSlash(right)];
  return a === b || b.startsWith(`${a}/`) || a.startsWith(`${b}/`);
}

/** Whether the docs list names the path: an entry equals it or is a folder above it, as the checks match that list. */
export function isDoc(path: string, docs: readonly string[]): boolean {
  return docs.some(
    (entry) => withoutSlash(path) === withoutSlash(entry) || withoutSlash(path).startsWith(`${withoutSlash(entry)}/`),
  );
}

/**
 * For every overlapping pair of entries of the two lists, the narrower entry (the longer one, the left one when equal);
 * each once, in the order of `left`. An entry the docs list names ties nothing and is left out of both lists first.
 */
export function sharedFiles(left: readonly string[], right: readonly string[], docs: readonly string[]): string[] {
  const others = right.filter((entry) => !isDoc(entry, docs));
  const narrower = left
    .filter((entry) => !isDoc(entry, docs))
    .flatMap((entry) =>
      others
        .filter((other) => filesOverlap(entry, other))
        .map((other) => (withoutSlash(other).length > withoutSlash(entry).length ? other : entry)),
    );
  return [...new Set(narrower)];
}
