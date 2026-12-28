import type { WorkKey } from '../../../history/stats/kept-needs';
import type { KeptNeedsRepository } from '../../../history/stats/kept-needs.repository';
import type { WorkNeed } from '../../../sandbox/limits/work-room';
import { needWithServices, selectedServices } from '../../services/check-input';
import { serviceKey } from '../../services/with-services';
import { shellWorkKey } from '../../project/run-shell';
import type { CheckEntry } from '../../image/manifest-types';
import type { CheckedRepo } from '../../project/types';

type CheckAt = Pick<CheckedRepo, 'mount' | 'prepared'>;

/** A check command of a repository: its name, and its entry in the manifest, which names the services it selects. */
interface CheckCommand {
  name: string;
  entry?: CheckEntry;
}

/**
 * The kept keys of the check commands of a repository, and of each service that any of them selects, once each: the
 * services a check starts beside it.
 */
export function checkKeys(repo: CheckAt, commands: CheckCommand[]): WorkKey[] {
  const at = { path: repo.mount.hostPath, commit: repo.prepared.services?.commit ?? '' };
  const services = new Set(commands.flatMap(({ entry }) => selectedServices(repo.prepared, entry)));
  return [
    ...commands.map(({ name }) => shellWorkKey(repo.mount, name, 'checks', name)),
    ...[...services].map((name) => serviceKey(at, name)),
  ];
}

/**
 * What the check command and the services beside it need of the room: the memory of the check and of each service
 * from the kept values, and the check's cores. It sends no query: the keys are loaded before. Undefined without kept needs.
 */
export function checkNeed(
  needs: Pick<KeptNeedsRepository, 'need'> | undefined,
  repo: CheckAt,
  command: CheckCommand,
): WorkNeed | undefined {
  if (!needs) {
    return undefined;
  }
  const [check, ...services] = checkKeys(repo, [command]);
  return needWithServices(needs, check, services, false);
}
