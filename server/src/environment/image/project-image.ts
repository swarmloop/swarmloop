import { execFile } from 'child_process';
import { createHash } from 'crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import type { TailKeeper } from '../../core/output/run-logs';
import { git, GIT_LIMITS, gitDetail } from '../../git/git';
import { git as unrecordedGit } from '../../git/worktree-tree';
import type { DockerRunner } from '../../sandbox/sandbox.service';
import type { EnvironmentConfig } from './manifest-types';

const run = promisify(execFile);
/** A pull or a build takes longer than the 30 s that quick docker calls get. */
const IMAGE_TIMEOUT_MS = 20 * 60_000;
const KEEP_TAGS = 3;
export const DEFAULT_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';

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

/** The config of a build: the Dockerfile and its context, and the name of the repository they are read from. */
type BuildConfig = Pick<EnvironmentConfig, 'image' | 'dockerfile' | 'context'> & {
  /** The repository's name for the main paths, the project's name when none is given. It is not part of the tag. */
  repository?: string;
};

export function projectSlug(project: string): string {
  return project.toLowerCase().replace(/[^a-z0-9_.-]/g, '-');
}

function imageRepository(project: string): string {
  return `swarmloop-env-${projectSlug(project)}`;
}

/** The Dockerfile of a project image did not build. */
export class ImageBuildFailed extends SwarmloopError {
  constructor(
    message: string,
    /** The Dockerfile that did not build. */
    readonly file: string,
    /** The content id that names the image tag: the same Dockerfile and context fail the same way. */
    readonly content: string,
  ) {
    super(message);
    this.name = 'ImageBuildFailed';
  }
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

/**
 * The image the agent works in: pulled once, or built from the committed Dockerfile and reused until it changes.
 * A failed build's message keeps the tail of docker's output; `keep` writes the whole output to a run log file.
 */
export async function resolveProjectImage(
  docker: DockerRunner,
  repoPath: string,
  project: string,
  config: BuildConfig,
  ref: string,
  keep: TailKeeper,
  options?: BuildOptions,
): Promise<string> {
  if (config.image) {
    if (!(await isLocal(docker, config.image))) {
      try {
        await docker(['pull', config.image], IMAGE_TIMEOUT_MS);
      } catch (error) {
        throw new SwarmloopError(`image ${config.image} cannot be pulled: ${errorText(error)}`);
      }
    }
    return config.image;
  }
  const dockerfile = config.dockerfile ?? '';
  const context = config.context ?? '.';
  const repository = imageRepository(project);
  const contexts = await resolveContexts(options?.contexts ?? {});
  const content = await contentId(repoPath, dockerfile, context, ref, config.repository ?? project, options, contexts);
  const tag = `${repository}:${content}`;
  if (await isLocal(docker, tag)) {
    return tag;
  }
  const temps: string[] = [];
  try {
    const main = await mainSource(repoPath, dockerfile, context, ref, options?.address, temps);
    const values = await contextValues(contexts, temps);
    try {
      await docker(
        [
          'buildx',
          'build',
          '--load',
          '--progress=plain',
          '-t',
          tag,
          '-f',
          main.file,
          ...buildFlags(options, values),
          main.context,
        ],
        IMAGE_TIMEOUT_MS,
      );
    } catch (error) {
      const tail = await keep(`build-${content}`, errorText(error));
      throw new ImageBuildFailed(`image build from ${dockerfile} failed: ${tail}`, dockerfile, content);
    }
  } finally {
    for (const temp of temps) {
      rmSync(temp, { recursive: true, force: true });
    }
  }
  await removeOldTags(docker, repository, tag);
  return tag;
}

/** Git already hashes content: the tree of the build context and the blob of the Dockerfile name the image exactly. Options add their stable form. */
async function contentId(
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

async function resolveContexts(contexts: Record<string, BuildContext | string>): Promise<ResolvedContext[]> {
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
async function contextValues(contexts: ResolvedContext[], temps: string[]): Promise<[string, string][]> {
  const values: [string, string][] = [];
  for (const { name, id, source } of contexts) {
    values.push([name, typeof source === 'string' ? source : await extractFiles(source.repoPath, [id], temps)]);
  }
  return values;
}

/** The main context and Dockerfile, exported from the commit into a folder of their own; a git address is passed on as it is. */
async function mainSource(
  repoPath: string,
  dockerfile: string,
  context: string,
  ref: string,
  address: string | undefined,
  temps: string[],
): Promise<MainSource> {
  if (address !== undefined) {
    return { file: dockerfile, context: address };
  }
  const paths = context === '.' ? ['.'] : [context, dockerfile];
  const files = await extractFiles(repoPath, [ref, '--', ...paths], temps);
  return { file: join(files, dockerfile), context: join(files, context) };
}

/**
 * Exports what `treeish` names (a commit with paths, or a tree) into a temporary folder of its own, and returns the
 * folder holding the files. The archive stays beside that folder, never inside it, and every folder is removed by the caller.
 */
async function extractFiles(repoPath: string, treeish: string[], temps: string[]): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'swarmloop-env-image-'));
  temps.push(dir);
  const files = join(dir, 'files');
  mkdirSync(files);
  const archive = join(dir, 'export.tar');
  await unrecordedGit(repoPath, ['archive', '--format=tar', '-o', archive, ...treeish], undefined, GIT_LIMITS.default);
  await run('tar', ['-xf', archive, '-C', files]);
  return files;
}

/** The flags of the options, the arguments sorted by name; a context names the value docker reads. */
function buildFlags(options: BuildOptions | undefined, values: [string, string][]): string[] {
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

/** The value of a variable as the image sets it, or undefined when the image does not set it. A docker or parse error is thrown. */
export async function imageEnv(docker: DockerRunner, image: string, name: string): Promise<string | undefined> {
  const raw = await docker(['image', 'inspect', '--format', '{{json .Config.Env}}', image]);
  const env = JSON.parse(raw.trim() || '[]') as unknown;
  const prefix = `${name}=`;
  const found = Array.isArray(env)
    ? env.find((item): item is string => typeof item === 'string' && item.startsWith(prefix))
    : undefined;
  return found?.slice(prefix.length);
}

/** PATH as the image sets it, so its own tools stay where the image put them. */
export async function imagePath(docker: DockerRunner, image: string): Promise<string> {
  try {
    const path = (await imageEnv(docker, image, 'PATH')) ?? '';
    return /^[A-Za-z0-9_./:-]+$/.test(path) ? path : DEFAULT_PATH;
  } catch {
    return DEFAULT_PATH;
  }
}

async function isLocal(docker: DockerRunner, image: string): Promise<boolean> {
  try {
    await docker(['image', 'inspect', image]);
    return true;
  } catch {
    return false;
  }
}

/** Keeps the newest tags, the one just built first. Failures are ignored. */
async function removeOldTags(docker: DockerRunner, repository: string, current: string): Promise<void> {
  try {
    const listed = await docker([
      'image',
      'ls',
      '--filter',
      `reference=${repository}:*`,
      '--format',
      '{{.Repository}}:{{.Tag}}',
    ]);
    const tags = listed
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && line !== current);
    for (const tag of tags.slice(KEEP_TAGS - 1)) {
      await docker(['rmi', tag]).catch(() => undefined);
    }
  } catch {
    return;
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
