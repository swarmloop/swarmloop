import type { WorkKey } from '../../../history/stats/kept-needs';
import type { KeptNeedsRepository } from '../../../history/stats/kept-needs.repository';
import type { WorkNeed } from '../../../sandbox/limits/work-room';
import { serviceNames } from '../../services/check-input';
import { serviceKey } from '../../services/with-services';
import { shellWorkKey } from '../../project/run-shell';
import type { CheckedRepo } from '../../project/types';

type CheckAt = Pick<CheckedRepo, 'mount' | 'prepared'>;

/** The kept keys of the check commands named `names` of a repository, and of each service its checks start beside them. */
export function checkKeys(repo: CheckAt, names: string[]): WorkKey[] {
  const at = { path: repo.mount.hostPath, commit: repo.prepared.services?.commit ?? '' };
  return [
    ...names.map((name) => shellWorkKey(repo.mount, name, { name })),
    ...serviceNames(repo.prepared).map((name) => serviceKey(at, name)),
  ];
}

/**
 * What the check named `name` and the services beside it need of the room: the memory of the check and of each service
 * from the kept values, and the check's cores. It sends no query: the keys are loaded before. Undefined without kept needs.
 */
export function checkNeed(
  needs: Pick<KeptNeedsRepository, 'need'> | undefined,
  repo: CheckAt,
  name: string,
): WorkNeed | undefined {
  if (!needs) {
    return undefined;
  }
  const [check, ...services] = checkKeys(repo, [name]);
  const own = needs.need(check, false);
  return {
    memoryBytes: services.reduce((sum, key) => sum + needs.need(key, false).memoryBytes, own.memoryBytes),
    cpus: own.cpus,
  };
}
