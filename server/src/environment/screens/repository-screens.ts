import { readFile } from 'fs/promises';
import { join } from 'path';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { captureTree } from '../../git/worktree-tree';
import { fromSwarmloop, readEnvironmentConfig, SWARMLOOP_FILE, SwarmloopJsonError } from '../project/config';
import type { EnvironmentConfig } from '../image/manifest-types';
import { committedFile, committedRegularFile, committedVersions, unrecordedRead } from '../image/committed-file';

/** The length of a short git id, as the versions of the screens name it. */
const SHORT_ID = 7;

/** Where a manifest was read: a git tree or a commit, or the last commit whose file parses. */
type Kind = 'tree' | 'head' | 'parsing';

interface Source {
  environment: EnvironmentConfig | null;
  kind: Kind;
  /** The tree id for `tree`, the commit id for `parsing`, and `HEAD` for `head`. */
  id: string;
}

/** The screens of one repository, as the manifest of one version gives them, with the words that say which version. */
export interface RepositoryScreens {
  environment: EnvironmentConfig;
  pages: string[];
  version: string;
}

/**
 * The manifest text of the folder when it may name screens, else null. A file that parses and names none is a project without
 * screens, which costs no git read; a file that does not parse may still have screens in its versions, so it is read on.
 */
async function folderManifest(path: string): Promise<string | null> {
  try {
    const text = await readFile(join(path, SWARMLOOP_FILE), 'utf8');
    return text.includes('"screens"') || !isJson(text) ? text : null;
  } catch {
    return null;
  }
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** The newest committed version of the manifest that parses and validates, or no environment when none does. */
async function lastParsingEnvironment(path: string): Promise<Source> {
  for (const commit of await committedVersions(path, SWARMLOOP_FILE)) {
    const environment = parsedOrNull(await committedRegularFile(path, SWARMLOOP_FILE, commit));
    if (environment) {
      return { environment, kind: 'parsing', id: commit };
    }
  }
  return { environment: null, kind: 'parsing', id: '' };
}

function parsedOrNull(text: string | null): EnvironmentConfig | null {
  if (text === null) {
    return null;
  }
  try {
    return fromSwarmloop(text);
  } catch {
    return null;
  }
}

/** The manifest at a tree or a commit. An error of `fallsBack` reads the newest committed version that parses instead. */
async function readAt(
  path: string,
  ref: string,
  kind: 'tree' | 'head',
  fallsBack: typeof SwarmloopError,
): Promise<Source> {
  try {
    return { environment: await readEnvironmentConfig(path, ref), kind, id: ref };
  } catch (error) {
    if (!(error instanceof fallsBack)) {
      throw error;
    }
    return lastParsingEnvironment(path);
  }
}

/**
 * The manifest as the folder's working tree has it. The folder file is compared with the committed one, and only when they
 * differ the tree is captured, so an unchanged file costs no capture. A captured tree that does not read (a broken edit of
 * the agent, say) falls back to the committed versions, so the agent that repairs the file can still start.
 */
async function readWorking(path: string, folder: string): Promise<Source> {
  const committed = await committedFile(path, SWARMLOOP_FILE, 'HEAD');
  const captured = committed?.trim() === folder.trim() ? null : await captureTree(path);
  return captured
    ? readAt(path, captured.tree, 'tree', SwarmloopError)
    : readAt(path, 'HEAD', 'head', SwarmloopJsonError);
}

/** The words that say a screens version is the tree as it is, with its short id. */
export function treeVersion(tree: string): string {
  return `the tree as it is (${tree.slice(0, SHORT_ID)})`;
}

/** The words that say which version the screens are read from, with its short id. */
async function versionOf(path: string, source: Source): Promise<string> {
  switch (source.kind) {
    case 'tree':
      return treeVersion(source.id);
    case 'parsing':
      return `the last commit whose file parses (${source.id.slice(0, SHORT_ID)})`;
    case 'head': {
      const head = (await unrecordedRead(['-C', path, 'rev-parse', 'HEAD'])).trim();
      return `the last commit (${head.slice(0, SHORT_ID)})`;
    }
  }
}

/**
 * The one reader of a repository's screens, for every step: its environment, the names of its screen pages and the version
 * they were read from. With `tree`, the manifest at that git tree. Without it, the manifest as the folder's working tree has
 * it: the committed one when the folder file equals it, else the tree the checkout captures, so an uncommitted edit of
 * `screens` takes effect at once. On both paths a folder file that names no screens (and parses) gives null with no git
 * read, so a project without screens runs no git command. A manifest that does not parse, or one the captured tree cannot
 * read, gives the screens of the newest commit whose manifest parses, so a broken file does not hide the screens the checks
 * and the browser need; with no such commit it names no screens. A broken file must not stop an agent from starting that can
 * repair it; the checks report it. A committed manifest that parses but breaks its schema still throws.
 */
export async function repositoryScreens(path: string, tree?: string): Promise<RepositoryScreens | null> {
  const folder = await folderManifest(path);
  if (folder === null) {
    return null;
  }
  const source =
    tree === undefined ? await readWorking(path, folder) : await readAt(path, tree, 'tree', SwarmloopJsonError);
  const screens = source.environment?.screens;
  if (!source.environment || !screens) {
    return null;
  }
  return {
    environment: source.environment,
    pages: screens.pages.map((page) => page.name),
    version: await versionOf(path, source),
  };
}
