import { rmSync } from 'fs';
import { unlessHalted } from '../../core/errors/halted-runs';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import type { TailKeeper } from '../../core/output/run-logs';
import type { DockerRunner } from '../../sandbox/sandbox.service';
import type { EnvironmentConfig } from './manifest-types';
import { buildFlags, contentId, contextValues, mainSource, resolveContexts, type BuildOptions } from './build-source';

export { SourceUnreadable, type BuildContext, type BuildOptions } from './build-source';

/** A pull or a build takes longer than the 30 s that quick docker calls get. */
const IMAGE_TIMEOUT_MS = 20 * 60_000;
const KEEP_TAGS = 3;
export const DEFAULT_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';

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
  /** The run's halt: an abort ends the pull, the build and the exports with its reason, and no build starts after it. */
  signal?: AbortSignal,
): Promise<string> {
  if (config.image) {
    if (!(await isLocal(docker, config.image, signal))) {
      try {
        await docker(['pull', config.image], IMAGE_TIMEOUT_MS, signal);
      } catch (error) {
        signal?.throwIfAborted();
        throw new SwarmloopError(`image ${config.image} cannot be pulled: ${errorText(error)}`);
      }
    }
    return config.image;
  }
  const dockerfile = config.dockerfile ?? '';
  const context = config.context ?? '.';
  const repository = imageRepository(project);
  const contexts = await resolveContexts(options?.contexts ?? {}).catch(unlessHalted(signal));
  const content = await contentId(
    repoPath,
    dockerfile,
    context,
    ref,
    config.repository ?? project,
    options,
    contexts,
  ).catch(unlessHalted(signal));
  const tag = `${repository}:${content}`;
  if (await isLocal(docker, tag, signal)) {
    return tag;
  }
  const temps: string[] = [];
  try {
    const main = await mainSource(repoPath, dockerfile, context, ref, options?.address, temps, signal);
    const values = await contextValues(contexts, temps, signal);
    signal?.throwIfAborted();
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
        signal,
      );
    } catch (error) {
      signal?.throwIfAborted();
      const tail = await keep(`build-${content}`, errorText(error));
      throw new ImageBuildFailed(`image build from ${dockerfile} failed: ${tail}`, dockerfile, content);
    }
  } finally {
    for (const temp of temps) {
      rmSync(temp, { recursive: true, force: true });
    }
  }
  await removeOldTags(docker, repository, tag, signal);
  return tag;
}

/** The value of a variable as the image sets it, or undefined when the image does not set it. A docker or parse error is thrown. */
export async function imageEnv(
  docker: DockerRunner,
  image: string,
  name: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const raw = await docker(['image', 'inspect', '--format', '{{json .Config.Env}}', image], undefined, signal);
  const env = JSON.parse(raw.trim() || '[]') as unknown;
  const prefix = `${name}=`;
  const found = Array.isArray(env)
    ? env.find((item): item is string => typeof item === 'string' && item.startsWith(prefix))
    : undefined;
  return found?.slice(prefix.length);
}

/** PATH as the image sets it, so its own tools stay where the image put them. */
export async function imagePath(docker: DockerRunner, image: string, signal?: AbortSignal): Promise<string> {
  try {
    const path = (await imageEnv(docker, image, 'PATH', signal)) ?? '';
    return /^[A-Za-z0-9_./:-]+$/.test(path) ? path : DEFAULT_PATH;
  } catch {
    signal?.throwIfAborted();
    return DEFAULT_PATH;
  }
}

async function isLocal(docker: DockerRunner, image: string, signal?: AbortSignal): Promise<boolean> {
  try {
    await docker(['image', 'inspect', image], undefined, signal);
    return true;
  } catch {
    signal?.throwIfAborted();
    return false;
  }
}

/** Keeps the newest tags, the one just built first. Failures are ignored, but not a halt: it ends the image build. */
async function removeOldTags(
  docker: DockerRunner,
  repository: string,
  current: string,
  signal?: AbortSignal,
): Promise<void> {
  try {
    const listed = await docker(
      ['image', 'ls', '--filter', `reference=${repository}:*`, '--format', '{{.Repository}}:{{.Tag}}'],
      undefined,
      signal,
    );
    const tags = listed
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && line !== current);
    for (const tag of tags.slice(KEEP_TAGS - 1)) {
      await docker(['rmi', tag]).catch(() => undefined);
    }
  } catch {
    signal?.throwIfAborted();
    return;
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
