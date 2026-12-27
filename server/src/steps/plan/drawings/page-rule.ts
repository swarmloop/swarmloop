import type { PlanResult } from '../../../agent-result/definitions/plan/plan';
import { SWARMLOOP_FILE } from '../../../environment/project/config';
import { itemFiles } from '../../shared/planning/answer-checks/item-files';
import { sameFile } from '../../shared/subtasks/file-overlap';

/**
 * The paths of the environment file of the run's repositories: the bare name, which an entry without a repository names
 * for each of them, and the name in front of each repository's name.
 */
function manifestPaths(repos: readonly string[]): string[] {
  return [SWARMLOOP_FILE, ...repos.map((name) => `${name}/${SWARMLOOP_FILE}`)];
}

/**
 * Whether the plan's own items or tasks change the project's environment file, which adds the screens the plan may
 * draw: a page the screens lack is drawn only then.
 */
export function addsScreens(result: Pick<PlanResult, 'plan' | 'tasks'>, repos: readonly string[]): boolean {
  const named = [...result.plan.flatMap(itemFiles), ...result.tasks.flatMap((task) => task.files)];
  const manifests = manifestPaths(repos);
  return named.some((file) => manifests.some((manifest) => sameFile(file.trim(), manifest, repos)));
}
