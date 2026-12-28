import { basename } from 'path';
import { resolveProjectImage } from '../../image/project-image';
import type { DockerRunner } from '../../../sandbox/sandbox.service';
import type { ServicePlan } from '../../../sandbox/launch/service-args';
import { ServicesFailed } from '../failed';
import type { RepositoryAt } from '../repository-paths';

/** A pull takes longer than the 30 s that quick docker calls get. */
const PULL_MS = 20 * 60_000;

interface ServiceImageDeps {
  docker: DockerRunner;
  /** The folder of a checkout by name on this machine, or null when there is none. */
  pathOf: (name: string) => Promise<string | null>;
  /** The names of the repositories of the run: a `use` entry builds in no other checkout of this server. */
  repositories: () => Promise<string[]>;
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The image of a service. An `image` is pulled when docker does not have it. A `build` is built once per content and
 * commit, in the repository under test at its commit, or in the repository of the run and the commit its `use` entry names; its tag
 * carries the service's name, so it never evicts a tag of the project's own image.
 */
export async function serviceImage(deps: ServiceImageDeps, plan: ServicePlan, repo: RepositoryAt): Promise<string> {
  const { source } = plan;
  try {
    if ('image' in source) {
      await deps.docker(['image', 'inspect', source.image]).catch(() => deps.docker(['pull', source.image], PULL_MS));
      return source.image;
    }
    const { repository, commit, dockerfile, context } = source.build;
    if (repository !== undefined && !(await deps.repositories()).includes(repository)) {
      throw new Error(`the repository ${repository} is not one of the repositories of this run`);
    }
    const path = repository === undefined ? repo.path : await deps.pathOf(repository);
    if (path === null) {
      throw new Error(`the repository ${repository ?? ''} is not a checkout of this server`);
    }
    const project = `${repository ?? basename(repo.path)}-${plan.name}`;
    return await resolveProjectImage(deps.docker, path, project, { dockerfile, context }, commit ?? repo.commit);
  } catch (error) {
    throw new ServicesFailed(`service ${plan.name} did not build:\n${reason(error)}`);
  }
}

/** The image of each service, one build or pull each: before any volume, so a build that fails leaves nothing behind. */
export async function imagesOf(
  deps: ServiceImageDeps,
  plans: ServicePlan[],
  repo: RepositoryAt,
): Promise<Map<string, string>> {
  const images = new Map<string, string>();
  for (const plan of plans) {
    images.set(plan.name, await serviceImage(deps, plan, repo));
  }
  return images;
}
