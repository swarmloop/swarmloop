import { basename } from 'path';
import {
  type BuildContext,
  type BuildOptions,
  imageEnv,
  resolveProjectImage,
  SourceUnreadable,
} from '../../image/project-image';
import type { TailKeeper } from '../../../core/output/run-logs';
import type { DockerRunner } from '../../../sandbox/sandbox.service';
import type { BuildSource, ServiceBuild, ServicePlan } from '../../../sandbox/launch/service-args';
import { ServicesFailed, type ServiceOrigin } from '../failed';
import type { RepositoryAt } from '../repository-paths';

/** A pull takes longer than the 30 s that quick docker calls get. */
const PULL_MS = 20 * 60_000;
/** The os, architecture and variant of an image as `docker image inspect` prints them. */
const PLATFORM_FORMAT = '{{.Os}}/{{.Architecture}}{{if .Variant}}/{{.Variant}}{{end}}';
/** The architecture names that a platform may give, as docker names them. */
const ARCHITECTURES: Record<string, string> = { x86_64: 'amd64', aarch64: 'arm64' };

interface ServiceImageDeps {
  docker: DockerRunner;
  /** Keeps the tail of a failed build's output and writes the whole output to the run log. */
  keep: TailKeeper;
  /** The folder of a checkout by name on this machine, or null when there is none. */
  pathOf: (name: string) => Promise<string | null>;
  /** The names of the repositories of the run: a `use` entry builds in no other checkout of this server. */
  repositories: () => Promise<string[]>;
  /** The run's halt: an abort ends a build with its reason, and no build starts after it. */
  signal?: AbortSignal;
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The image of a service. An `image` is pulled when docker does not have it, or does not have it for the service's
 * platform. A `build` is built once per content and commit, from the repository under test at its commit; its tag
 * carries the service's name, so it never evicts a tag of the project's own image.
 */
export async function serviceImage(
  deps: ServiceImageDeps,
  plan: ServicePlan,
  repo: RepositoryAt,
  compose: string,
): Promise<string> {
  const origin = originOf(plan, repo, compose);
  const image = await resolvedImage(deps, plan, repo).catch((error: unknown) => {
    throw new ServicesFailed(
      `service ${plan.name} did not build:\n${reason(error)}`,
      plan.name,
      errorOrigin(error, origin),
    );
  });
  if (plan.clock) {
    await requirePreload(deps, plan, image, origin);
  }
  return image;
}

/** Where a service's image is read: the repository under test at its commit, and its Dockerfile for a build or the compose file for a pull. */
function originOf(plan: ServicePlan, repo: RepositoryAt, compose: string): ServiceOrigin {
  return {
    repository: basename(repo.path),
    commit: repo.commit,
    path: 'build' in plan.source ? plan.source.build.dockerfile : compose,
  };
}

/** A source that cannot be read names its own repository, commit and path; any other failure keeps the service's origin. */
function errorOrigin(error: unknown, origin: ServiceOrigin): ServiceOrigin {
  return error instanceof SourceUnreadable
    ? { repository: error.repository, commit: error.ref, path: error.path }
    : origin;
}

function resolvedImage(deps: ServiceImageDeps, plan: ServicePlan, repo: RepositoryAt): Promise<string> {
  const { source } = plan;
  return 'image' in source
    ? pulledImage(deps, source.image, plan.platform)
    : builtImage(deps, plan, source.build, repo);
}

/**
 * A `clock` service preloads the faketime library its image installs. LD_PRELOAD is the compose environment's when
 * compose sets it, else the image's; the image is inspected only when compose does not set it.
 */
async function requirePreload(
  deps: ServiceImageDeps,
  plan: ServicePlan,
  image: string,
  origin: ServiceOrigin,
): Promise<void> {
  const preload = plan.environment.LD_PRELOAD ?? (await imagePreload(deps, plan, image, origin));
  if (!preload) {
    throw new ServicesFailed(
      `service ${plan.name}: \`clock\` needs LD_PRELOAD, so the service's Dockerfile installs the faketime package of its own distribution and preloads it`,
      plan.name,
      origin,
    );
  }
}

async function imagePreload(
  deps: ServiceImageDeps,
  plan: ServicePlan,
  image: string,
  origin: ServiceOrigin,
): Promise<string | undefined> {
  return imageEnv(deps.docker, image, 'LD_PRELOAD').catch((error: unknown) => {
    throw new ServicesFailed(
      `service ${plan.name}: its image could not be inspected for LD_PRELOAD:\n${reason(error)}`,
      plan.name,
      origin,
    );
  });
}

/** The image is pulled when docker does not have it, and again when the local one is of another platform. */
async function pulledImage(deps: ServiceImageDeps, image: string, platform: string | undefined): Promise<string> {
  if (platform === undefined) {
    await deps.docker(['image', 'inspect', image]).catch(() => deps.docker(['pull', image], PULL_MS));
    return image;
  }
  const local = await deps.docker(['image', 'inspect', '--format', PLATFORM_FORMAT, image]).catch(() => null);
  if (local === null || !matchesPlatform(local, platform)) {
    await deps.docker(['pull', '--platform', platform, image], PULL_MS);
  }
  return image;
}

/** Whether a local image's platform is the one asked: a platform with no variant matches any variant, and arm64/v8 is arm64. */
function matchesPlatform(local: string, wanted: string): boolean {
  const [os, arch, variant] = normalParts(local);
  const [wantedOs, wantedArch, wantedVariant] = normalParts(wanted);
  return os === wantedOs && arch === wantedArch && (wantedVariant === undefined || variant === wantedVariant);
}

function normalParts(platform: string): [string, string, string | undefined] {
  const [os = '', name = '', variant] = platform.trim().split('/');
  const arch = ARCHITECTURES[name] ?? name;
  return [os, arch, arch === 'arm64' && variant === 'v8' ? undefined : variant];
}

/** The build of a service, from the repository under test at its commit, with the options the build takes. */
async function builtImage(
  deps: ServiceImageDeps,
  plan: ServicePlan,
  build: ServiceBuild,
  repo: RepositoryAt,
): Promise<string> {
  const contexts = await contextsOf(deps, build, repo);
  const main = 'path' in build.context ? build.context.path : undefined;
  return resolveProjectImage(
    deps.docker,
    repo.path,
    `${basename(repo.path)}-${plan.name}`,
    { dockerfile: build.dockerfile, context: main, repository: basename(repo.path) },
    repo.commit,
    deps.keep,
    optionsOf(build, plan.platform, contexts),
    deps.signal,
  );
}

/** The named contexts of a build: its paths read at the commit under test, its addresses and images as strings, and the pinned repository's checkout. */
async function contextsOf(
  deps: ServiceImageDeps,
  build: ServiceBuild,
  repo: RepositoryAt,
): Promise<Record<string, BuildContext | string>> {
  const contexts: Record<string, BuildContext | string> = Object.fromEntries(
    Object.entries(build.contexts ?? {}).map(([name, source]): [string, BuildContext | string] => [
      name,
      valueOf(source, repo),
    ]),
  );
  if (build.repository !== undefined && build.commit !== undefined) {
    contexts[build.repository] = await pinnedCheckout(deps, build.repository, build.commit);
  }
  return contexts;
}

function valueOf(source: BuildSource | { image: string }, repo: RepositoryAt): BuildContext | string {
  if ('image' in source) {
    return `docker-image://${source.image}`;
  }
  if ('address' in source) {
    return source.address;
  }
  return { repoPath: repo.path, path: source.path, ref: repo.commit, repository: basename(repo.path) };
}

/** The whole folder of a `use` repository at its commit, from its checkout on this server; the run's own repositories only. */
async function pinnedCheckout(deps: ServiceImageDeps, repository: string, commit: string): Promise<BuildContext> {
  if (!(await deps.repositories()).includes(repository)) {
    throw new SourceUnreadable(
      `the repository ${repository} is not one of the repositories of this run`,
      repository,
      commit,
      '.',
    );
  }
  const path = await deps.pathOf(repository);
  if (path === null) {
    throw new SourceUnreadable(
      `the repository ${repository} is not a checkout of this server`,
      repository,
      commit,
      '.',
    );
  }
  return { repoPath: path, path: '.', ref: commit, repository };
}

/** The options a build takes beyond its context and Dockerfile; none when nothing applies, so the tag stays the plain one. */
function optionsOf(
  build: ServiceBuild,
  platform: string | undefined,
  contexts: Record<string, BuildContext | string>,
): BuildOptions | undefined {
  const address = 'address' in build.context ? build.context.address : undefined;
  const options: BuildOptions = {
    ...(build.args === undefined ? {} : { args: build.args }),
    ...(build.target === undefined ? {} : { target: build.target }),
    ...(platform === undefined ? {} : { platform }),
    ...(Object.keys(contexts).length === 0 ? {} : { contexts }),
    ...(address === undefined ? {} : { address }),
    ...(build.commit === undefined ? {} : { commit: build.commit }),
  };
  return Object.keys(options).length === 0 ? undefined : options;
}

/** The image of each service, one build or pull each: before any volume, so a build that fails leaves nothing behind. */
export async function imagesOf(
  deps: ServiceImageDeps,
  plans: ServicePlan[],
  repo: RepositoryAt,
  compose: string,
): Promise<Map<string, string>> {
  const images = new Map<string, string>();
  for (const plan of plans) {
    images.set(plan.name, await serviceImage(deps, plan, repo, compose));
  }
  return images;
}
