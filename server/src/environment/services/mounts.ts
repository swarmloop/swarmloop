import type { CheckNetwork } from '../../sandbox/containers/check-network';
import type { ServiceVolumes } from '../../sandbox/images/service-volumes';
import type { ServicePlan } from '../../sandbox/launch/service-args';
import { codeVolume, namedVolume, repoVolume } from '../../sandbox/launch/service-names';
import { STEADY_NOW } from '../../sandbox/render/steady-page';
import type { FileMount } from './copy-in';
import { failingAs } from './failed';
import { pathKind, withFolderTar, type RepositoryAt } from './repository-paths';

/** The repository paths of a plan as the start needs them: files to copy in, and the folders that fill volumes. */
interface PlannedMounts {
  plan: ServicePlan;
  files: FileMount[];
  /** The folders to fill: the volume and the repository path it takes. */
  folders: { volume: string; path: string }[];
}

/**
 * Looks each repository path of a plan up at the commit. A file leaves the mounts and is copied in; a folder is
 * filled into a volume, and one at the target of the service's `code` fills the copy itself.
 */
export async function mountsOf(repo: RepositoryAt, network: string, plans: ServicePlan[]): Promise<PlannedMounts[]> {
  const planned: PlannedMounts[] = [];
  for (const plan of plans) {
    const kept: ServicePlan['repoMounts'] = [];
    const one: PlannedMounts = { plan, files: [], folders: [] };
    for (const mount of plan.repoMounts) {
      if ((await pathKind(repo, plan.name, mount.path)) === 'file') {
        one.files.push({ path: mount.path, target: mount.target });
      } else if (mount.target === plan.code) {
        one.folders.push({ volume: codeVolume(network, plan.name), path: mount.path });
      } else {
        one.folders.push({ volume: repoVolume(network, plan.name, kept.length), path: mount.path });
        kept.push(mount);
      }
    }
    planned.push({ ...one, plan: { ...plan, repoMounts: kept } });
  }
  return planned;
}

/**
 * The volumes of the services: the repository folders, the named volumes, the copies of code and the clock file. A
 * volume that cannot be made is a failure of the service it is for.
 */
export async function createVolumes(
  volumes: ServiceVolumes,
  input: { repo: RepositoryAt; network: CheckNetwork },
  planned: PlannedMounts[],
  images: Map<string, string>,
  signal?: AbortSignal,
): Promise<void> {
  const { repo, network } = input;
  for (const { plan, folders } of planned) {
    for (const { volume, path } of folders) {
      await failingAs(plan.name, () =>
        withFolderTar(repo, path, (tar) => volumes.fillFromTar(network.name, volume, tar), signal),
      );
    }
  }
  const named = new Map(planned.flatMap(({ plan }) => plan.namedVolumes.map((volume) => [volume.name, plan.name])));
  for (const [name, service] of named) {
    await failingAs(service, () => volumes.createNamed(network.name, namedVolume(network.name, name)));
  }
  for (const { plan, folders } of planned) {
    const volume = codeVolume(network.name, plan.name);
    if (plan.code !== undefined && !folders.some((folder) => folder.volume === volume)) {
      const { code } = plan;
      await failingAs(plan.name, () => volumes.createCopy(network.name, volume, images.get(plan.name) ?? '', code));
    }
  }
  const clocked = planned.find(({ plan }) => plan.clock);
  if (clocked) {
    await failingAs(clocked.plan.name, () => volumes.createClock(network.name, STEADY_NOW));
  }
}
