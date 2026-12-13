const withoutSlash = (entry: string): string => (entry.endsWith('/') ? entry.slice(0, -1) : entry);

/**
 * Whether two entries of a task's files name overlapping paths: they are equal, or one is a folder above the other at a
 * `/` boundary, with or without a trailing slash (`server/src/agent` covers `server/src/agent/launch/launch.ts`, not
 * `server/src/agents/x.ts`). The one rule the file chain and the subtask rebase note use.
 */
export function filesOverlap(left: string, right: string): boolean {
  const [a, b] = [withoutSlash(left), withoutSlash(right)];
  return a === b || b.startsWith(`${a}/`) || a.startsWith(`${b}/`);
}

/** For every overlapping pair of entries of the two lists, the narrower entry (the longer one, the left one when equal); each once, in the order of `left`. */
export function sharedFiles(left: readonly string[], right: readonly string[]): string[] {
  const narrower = left.flatMap((entry) =>
    right
      .filter((other) => filesOverlap(entry, other))
      .map((other) => (withoutSlash(other).length > withoutSlash(entry).length ? other : entry)),
  );
  return [...new Set(narrower)];
}
