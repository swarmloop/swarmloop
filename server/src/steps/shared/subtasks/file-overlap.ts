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
export function namedRepository(entry: string, names: readonly string[]): string | undefined {
  return names.find((name) => entry === name || entry.startsWith(`${name}/`));
}

/**
 * The pairs of an entry in a map with no repository or one: one for each reading of `fileReadings`, except the empty one
 * a folder named by the repository leaves. When a reading is a doc of that repository, the entry ties nothing.
 */
function soleRepositoryPairs(entry: string, names: string[], docs: DocsLists): EntryPair[] {
  const repository = names[0] ?? '';
  const readings = fileReadings(entry, names).filter((path) => path !== '');
  if (readings.some((path) => isDoc(path, docs.get(repository) ?? []))) return [];
  return readings.map((path) => ({ repository, path, entry }));
}

/**
 * The pairs of an entry in a map with several repositories: a named entry belongs to its repository, and any other counts
 * for each repository of its side. A pair that is a doc of its own repository is dropped.
 */
function severalRepositoryPairs(entry: string, side: TaskFiles, names: string[], docs: DocsLists): EntryPair[] {
  const named = namedRepository(entry, names);
  const pairs: EntryPair[] =
    named !== undefined
      ? [{ repository: named, path: entry.slice(named.length + 1), entry }]
      : (side.repositories?.length ? side.repositories : names).map((repository) => ({
          repository,
          path: entry,
          entry,
        }));
  return pairs.filter(({ repository, path }) => !isDoc(path, docs.get(repository) ?? []));
}

/** The pairs of one side, read with the repositories of the map. */
function pairsOf(side: TaskFiles, docs: DocsLists): EntryPair[] {
  const names = [...docs.keys()];
  return side.files.flatMap((entry) =>
    names.length <= 1 ? soleRepositoryPairs(entry, names, docs) : severalRepositoryPairs(entry, side, names, docs),
  );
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
 * side (every repository of the map when the side names none). With one repository, an entry is compared both as written
 * and with its name in front read away (`fileReadings`), so `web/x.ts`, `x.ts` and the folder `web` tie. An entry that
 * the docs list of its own repository names under any of these readings ties nothing.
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
 * front, while its merged files carry none. With several, an entry that names its repository is read as written, and an
 * entry that names none is read as written and under each repository's name, as the merged files of a repository carry it.
 */
export function fileReadings(entry: string, repos: readonly string[]): string[] {
  const [only] = repos;
  if (repos.length === 1) return entry.startsWith(`${only}/`) ? [entry, entry.slice(only.length + 1)] : [entry];
  if (namedRepository(entry, repos) !== undefined) return [entry];
  return [entry, ...repos.map((repository) => `${repository}/${entry}`)];
}

/** Whether two entries of a run name the same file, under one of the readings of `fileReadings`. */
export function sameFile(left: string, right: string, repos: readonly string[]): boolean {
  const rightReadings = fileReadings(right, repos);
  return fileReadings(left, repos).some((path) => rightReadings.includes(path));
}

/**
 * Whether a list of a run's files covers a file, read as the run's files are named. With one repository that is
 * `sameFile` against the list. With several, a file that names no repository stands for each of them, so the list covers
 * it only when it holds it unnamed or names it under every repository; a file that names its repository is covered by
 * itself or by the unnamed entry.
 */
export function listsFile(list: readonly string[], file: string, repos: readonly string[]): boolean {
  const listed = (path: string) => list.some((entry) => sameFile(entry, path, repos));
  if (repos.length < 2 || namedRepository(file, repos) !== undefined) return listed(file);
  return list.includes(file) || repos.every((repository) => listed(`${repository}/${file}`));
}
