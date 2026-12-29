import { execFile } from 'child_process';
import { createHash } from 'crypto';
import { mkdirSync, mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { git, GIT_LIMITS, gitDetail } from '../../git/git';
import { git as unrecordedGit } from '../../git/worktree-tree';

const run = promisify(execFile);

/** A folder of a repository at a commit, read as a named build context of its own. */
export interface BuildContext {
  /** The checkout the folder is read from on this server. */
  repoPath: string;
  /** A folder of the repository, `.` for its root. */
  path: string;
  /** The commit the folder is read at. */
  ref: string;
  /** The repository's name, named when the folder is not committed. */
  repository: string;
}

/** What a build takes beyond its context and Dockerfile, as compose gives it. A context is a BuildContext, or a string docker reads as it is. */
export interface BuildOptions {
  args?: Record<string, string>;
  target?: string;
  platform?: string;
  contexts?: Record<string, BuildContext | string>;
  /** The pinned commit of a `use` repository, hashed with the options in place of the commit under test. */
  commit?: string;
  /** A git address used as the main context: it is passed on, not exported, and the Dockerfile is its file. */
  address?: string;
}

/** A folder or file of a repository at a commit that a build reads and cannot read: it is not committed, or git cannot read it. */
export class SourceUnreadable extends SwarmloopError {
  constructor(
    message: string,
    /** The repository the folder or file is in. */
    readonly repository: string,
    /** The commit it is read at. */
    readonly ref: string,
    /** The folder or file, `.` for the repository's root. */
    readonly path: string,
  ) {
    super(message);
    this.name = 'SourceUnreadable';
  }
}

/** A named context with the git object id of its folder, or the string itself, which the tag hashes. */
interface ResolvedContext {
  name: string;
  id: string;
  source: BuildContext | string;
}

/** The main context and Dockerfile as docker reads them: a folder and a file of an export, or an address. */
interface MainSource {
  file: string;
  context: string;
}

/** Git already hashes content: the tree of the build context and the blob of the Dockerfile name the image exactly. Options add their stable form. */
export async function contentId(
  repoPath: string,
  dockerfile: string,
  context: string,
  ref: string,
  repository: string,
  options: BuildOptions | undefined,
  contexts: ResolvedContext[],
): Promise<string> {
  const address = options?.address;
  const parts =
    address === undefined
      ? await committedParts(repoPath, dockerfile, context, ref, repository)
      : [address, dockerfile];
  if (hasOptions(options)) {
    parts.push(optionsKey(options, contexts));
  }
  return createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 12);
}

/** The object ids of the main context's folder and of the Dockerfile at a commit. */
async function committedParts(
  repoPath: string,
  dockerfile: string,
  context: string,
  ref: string,
  repository: string,
): Promise<string[]> {
  return [
    await folderId(repoPath, context, ref, repository),
    dockerfile,
    await fileId(repoPath, dockerfile, ref, repository),
  ];
}

/** Whether a build has an option beyond its main context. An empty args or contexts map counts as none. */
function hasOptions(options: BuildOptions | undefined): options is BuildOptions {
  return (
    options !== undefined &&
    (Object.keys(options.args ?? {}).length > 0 ||
      options.target !== undefined ||
      options.platform !== undefined ||
      Object.keys(options.contexts ?? {}).length > 0 ||
      options.address !== undefined)
  );
}

/** The stable form of the options: sorted arguments, each context by its object id or string, and the pinned commit. */
function optionsKey(options: BuildOptions, contexts: ResolvedContext[]): string {
  return JSON.stringify({
    args: byName(options.args ?? {}),
    target: options.target ?? null,
    platform: options.platform ?? null,
    contexts: contexts.map(({ name, id }) => [name, id]),
    commit: options.commit ?? null,
  });
}

/** The entries of a map in name order, so the same map always builds and hashes the same way. */
function byName<T>(record: Record<string, T>): [string, T][] {
  return Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

export async function resolveContexts(contexts: Record<string, BuildContext | string>): Promise<ResolvedContext[]> {
  return Promise.all(
    byName(contexts).map(async ([name, source]) => ({
      name,
      id:
        typeof source === 'string'
          ? source
          : await folderId(source.repoPath, source.path, source.ref, source.repository),
      source,
    })),
  );
}

/** The value each named context has for docker: the exported folder of a path, or the string itself. */
export async function contextValues(
  contexts: ResolvedContext[],
  temps: string[],
  signal?: AbortSignal,
): Promise<[string, string][]> {
  const values: [string, string][] = [];
  for (const { name, id, source } of contexts) {
    values.push([name, typeof source === 'string' ? source : await extractFiles(source.repoPath, [id], temps, signal)]);
  }
  return values;
}

/** The main context and Dockerfile, exported from the commit into a folder of their own; a git address is passed on as it is. */
export async function mainSource(
  repoPath: string,
  dockerfile: string,
  context: string,
  ref: string,
  address: string | undefined,
  temps: string[],
  signal?: AbortSignal,
): Promise<MainSource> {
  if (address !== undefined) {
    return { file: dockerfile, context: address };
  }
  const paths = context === '.' ? ['.'] : [context, dockerfile];
  const files = await extractFiles(repoPath, [ref, '--', ...paths], temps, signal);
  return { file: join(files, dockerfile), context: join(files, context) };
}

/**
 * Exports what `treeish` names (a commit with paths, or a tree) into a temporary folder of its own, and returns the
 * folder holding the files. The archive stays beside that folder, never inside it, and every folder is removed by the caller.
 */
async function extractFiles(
  repoPath: string,
  treeish: string[],
  temps: string[],
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  const dir = mkdtempSync(join(tmpdir(), 'swarmloop-env-image-'));
  temps.push(dir);
  const files = join(dir, 'files');
  mkdirSync(files);
  const archive = join(dir, 'export.tar');
  await unrecordedGit(
    repoPath,
    ['archive', '--format=tar', '-o', archive, ...treeish],
    undefined,
    GIT_LIMITS.default,
    signal,
  );
  await run('tar', ['-xf', archive, '-C', files], { signal }).catch((error: unknown) => {
    signal?.throwIfAborted();
    throw error;
  });
  return files;
}

/** The flags of the options, the arguments sorted by name; a context names the value docker reads. */
export function buildFlags(options: BuildOptions | undefined, values: [string, string][]): string[] {
  return [
    ...byName(options?.args ?? {}).flatMap(([name, value]) => ['--build-arg', `${name}=${value}`]),
    ...(options?.target === undefined ? [] : ['--target', options.target]),
    ...(options?.platform === undefined ? [] : ['--platform', options.platform]),
    ...values.flatMap(([name, value]) => ['--build-context', `${name}=${value}`]),
  ];
}

/** The git object id of a folder at a commit; the repository's own root is the commit's tree. */
function folderId(repoPath: string, path: string, ref: string, repository: string): Promise<string> {
  return objectId(repoPath, path === '.' ? `${ref}^{tree}` : `${ref}:${path}`, path, ref, repository);
}

/** The git object id of a file at a commit. */
function fileId(repoPath: string, path: string, ref: string, repository: string): Promise<string> {
  return objectId(repoPath, `${ref}:${path}`, path, ref, repository);
}

/** git prints nothing for a path it does not have; its own fallback text stands for that. Any other failure keeps git's reason. */
const NO_GIT_DETAIL = 'git failed';

async function objectId(
  repoPath: string,
  spec: string,
  path: string,
  ref: string,
  repository: string,
): Promise<string> {
  try {
    return (await git(['-C', repoPath, 'rev-parse', '--verify', '--quiet', spec])).trim();
  } catch (error) {
    const detail = gitDetail(error);
    if (detail === NO_GIT_DETAIL) {
      throw new SourceUnreadable(`${path} is not committed in ${repository} at ${ref}`, repository, ref, path);
    }
    throw new SourceUnreadable(
      `${path} could not be read in ${repository} at ${ref}: ${detail}`,
      repository,
      ref,
      path,
    );
  }
}
