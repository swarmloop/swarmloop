const withoutSlash = (entry: string): string => (entry.endsWith('/') ? entry.slice(0, -1) : entry);

/**
 * Whether two entries of a task's files name overlapping paths: they are equal, or one is a folder above the other at a
 * `/` boundary, with or without a trailing slash (`server/src/agent` covers `server/src/agent/launch/launch.ts`, not
 * `server/src/agents/x.ts`). The one rule the file chain, an epic's part order and the subtask rebase note use; files
 * the docs list of their repository names tie nothing (`sharedFiles`).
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

/** The docs list of each repository, by its name. Its keys are the repositories of the backlog or the run. */
export type DocsLists = ReadonlyMap<string, readonly string[]>;

/** The files of a task or a part, and the repositories it names; a part names none. */
export interface TaskFiles {
  files: readonly string[];
  repositories?: readonly string[];
}

/**
 * One entry of a side's files: the repository it belongs to, the path it names there (empty when it names only the
 * repository) and the entry as written.
 */
interface EntryPair {
  repository: string;
  path: string;
  entry: string;
}

/** The repository that an entry names with its name or `<name>/`, when the map holds several. */
function namedRepository(entry: string, names: string[]): string | undefined {
  return names.find((name) => entry === name || entry.startsWith(`${name}/`));
}

/**
 * The pairs of one side: a named entry belongs to its repository, and any other counts for each repository of the side.
 */
function pairsOf(side: TaskFiles, docs: DocsLists): EntryPair[] {
  const names = [...docs.keys()];
  const pairs = side.files.flatMap((entry): EntryPair[] => {
    if (names.length <= 1) return [{ repository: names[0] ?? '', path: entry, entry }];
    const named = namedRepository(entry, names);
    if (named !== undefined) return [{ repository: named, path: entry.slice(named.length + 1), entry }];
    const owners = side.repositories?.length ? side.repositories : names;
    return owners.map((repository) => ({ repository, path: entry, entry }));
  });
  return pairs.filter(({ repository, path }) => !isDoc(path, docs.get(repository) ?? []));
}

/** Whether two pairs overlap: one repository, and their paths overlap or one names the whole repository. */
function pairsOverlap(left: EntryPair, right: EntryPair): boolean {
  if (left.repository !== right.repository) return false;
  if (left.path === '' || right.path === '') return true;
  return filesOverlap(left.path, right.path);
}

/** The entry of the narrower path of two overlapping pairs: the longer path, the left entry when equal. */
function narrowerEntry(left: EntryPair, right: EntryPair): string {
  return withoutSlash(right.path).length > withoutSlash(left.path).length ? right.entry : left.entry;
}

/**
 * For every overlapping pair of entries of the two sides, the narrower entry (the longer path, the left one when equal);
 * each once, in the order of `left`. An entry is compared with its repository: with several repositories an entry
 * starts with its repository's name (`web/README.md`), and an entry that names none counts for each repository of its
 * side (every repository of the map when the side names none). An entry the docs list of its own repository names ties
 * nothing.
 */
export function sharedFiles(left: TaskFiles, right: TaskFiles, docs: DocsLists): string[] {
  const others = pairsOf(right, docs);
  const narrower = pairsOf(left, docs).flatMap((pair) =>
    others.filter((other) => pairsOverlap(pair, other)).map((other) => narrowerEntry(pair, other)),
  );
  return [...new Set(narrower)];
}

/**
 * The ways an entry names a file of a run. A run with one repository may name the file with that repository's name in
 * front, while its merged files carry none; with several, every entry names its repository, so it is read as written.
 */
export function fileReadings(entry: string, repos: readonly string[]): string[] {
  const [only] = repos;
  return repos.length === 1 && entry.startsWith(`${only}/`) ? [entry, entry.slice(only.length + 1)] : [entry];
}

/** Whether two entries of a run name the same file, under one of the readings of `fileReadings`. */
export function sameFile(left: string, right: string, repos: readonly string[]): boolean {
  const rightReadings = fileReadings(right, repos);
  return fileReadings(left, repos).some((path) => rightReadings.includes(path));
}
