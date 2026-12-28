import { posix } from 'path';
import type { BuildSource, ServiceBuild } from '../../../sandbox/launch/service-args';
import type { ServiceUse } from '../../project/types';
import { refuse, repositoryPath } from './refuse';

/** The build of a compose service, as `docker-compose config --format json` prints it. */
export interface ComposeBuild {
  context: string;
  dockerfile?: string;
  args?: Record<string, string | null>;
  target?: string;
  additional_contexts?: Record<string, string>;
}

/**
 * A git address with a full commit after `#`, and an optional subfolder after `:`: docker reads it as it is. An http(s)
 * address is git only when its path ends in `.git`; any other is downloaded as a file, so its commit would not pin it.
 */
const GIT_ADDRESS = /^((?:https?:\/\/\S+\.git|ssh:\/\/\S+|git:\/\/\S+|git@\S+))#[0-9a-f]{40}(:\S+)?$/;
const IMAGE_SCHEME = 'docker-image://';

/** A path inside the repository or a git address with a full commit; anything else is refused by its key. */
function sourceOf(name: string, key: string, value: string): BuildSource {
  if (GIT_ADDRESS.test(value)) {
    return { address: value };
  }
  const path = repositoryPath(value);
  if (path === null) {
    throw refuse(name, key, 'is not a path inside the repository or a git address with a full commit');
  }
  return { path };
}

/** The main context: a docker image is only a named context, never the main one. */
function mainContextOf(name: string, context: string): BuildSource {
  if (context.startsWith(IMAGE_SCHEME)) {
    throw refuse(name, 'build.context', 'is a docker image, which is allowed only in additional_contexts');
  }
  return sourceOf(name, 'build.context', context);
}

/** The Dockerfile's name inside the build context: inside the folder of a path, and relative to a git address. */
function dockerfileOf(name: string, dockerfile: string, context: BuildSource): string {
  const file = 'address' in context ? dockerfile : fileInRepository(dockerfile, context.path);
  if (file === null || posix.isAbsolute(file) || file === '..' || file.startsWith('../')) {
    throw refuse(name, 'build.dockerfile', 'is not a file inside the build context');
  }
  return file;
}

function fileInRepository(dockerfile: string, folder: string): string | null {
  return posix.isAbsolute(dockerfile) ? repositoryPath(dockerfile) : posix.join(folder, dockerfile);
}

/** The named contexts of additional_contexts; the one named by the pinned repository is dropped before any check. */
function contextsOf(
  name: string,
  additional: Record<string, string>,
  pinnedRepository: string | undefined,
): Record<string, BuildSource | { image: string }> | undefined {
  const entries = Object.entries(additional)
    .filter(([context]) => context !== pinnedRepository)
    .map(([context, value]) => [context, contextValueOf(name, context, value)] as const);
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
}

function contextValueOf(name: string, context: string, value: string): BuildSource | { image: string } {
  if (value.startsWith(IMAGE_SCHEME)) {
    return { image: value.slice(IMAGE_SCHEME.length) };
  }
  return sourceOf(name, `build.additional_contexts.${context}`, value);
}

/** The build arguments; an argument compose prints with no value is left out. */
function argsOf(args: ComposeBuild['args']): Record<string, string> | undefined {
  const entries = Object.entries(args ?? {}).flatMap(([key, value]): [string, string][] =>
    value === null ? [] : [[key, value]],
  );
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
}

/**
 * The build of a service, as the plan takes it. Its main context and Dockerfile stay those of the repository that holds
 * the compose file, at the commit under test. With `repository` and `commit`, the named context of that repository is
 * the build's own, so the entry of additional_contexts with that name is not checked: it often points outside.
 */
export function buildOf(name: string, build: ComposeBuild, extra: ServiceUse): ServiceBuild {
  const pinned = extra.repository !== undefined && extra.commit !== undefined;
  const context = mainContextOf(name, build.context);
  const contexts = contextsOf(name, build.additional_contexts ?? {}, pinned ? extra.repository : undefined);
  const args = argsOf(build.args);
  return {
    context,
    dockerfile: dockerfileOf(name, build.dockerfile ?? 'Dockerfile', context),
    ...(args === undefined ? {} : { args }),
    ...(build.target === undefined ? {} : { target: build.target }),
    ...(contexts === undefined ? {} : { contexts }),
    ...(pinned ? { repository: extra.repository, commit: extra.commit } : {}),
  };
}
