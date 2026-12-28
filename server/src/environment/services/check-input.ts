import type { SandboxMount } from '../../core/files/sandbox-mount';
import type { WorkKey } from '../../history/stats/kept-needs';
import type { KeptNeedsRepository } from '../../history/stats/kept-needs.repository';
import type { WorkPeaks } from '../../history/visits/work-peaks';
import { CHECK_CPU_SHARES, SANDBOX_CPU_SHARES } from '../../sandbox/launch/launch';
import type { ServiceRunContext } from '../../sandbox/launch/service-args';
import type { CpuSlice } from '../../sandbox/launch/types';
import type { WorkNeed } from '../../sandbox/limits/work-room';
import type { CheckEntry } from '../image/manifest-types';
import type { PreparedEnvironment, ServicesConfig } from '../project/types';
import type { RepositoryAt } from './repository-paths';

/** What a step or check asks of its services: the compose file and the services of it to run, in the tree under test. */
export interface ServicesInput {
  key: string;
  step: string;
  attemptId: string;
  services?: ServicesConfig;
  /** The services to start, as the roots of the start: they and what they depend on. Without it, all of `services.use`. */
  selected?: string[];
  /** The tree under test: the repository on the server and the commit its paths and builds are read at. */
  repo: RepositoryAt;
  /** The cores, weight and memory of what the services serve. They take none of their own. */
  served: ServiceRunContext['served'];
  /** The start the service containers are counted under: the check's or the step's. With none, each counts by its own sample. */
  start?: string;
  /** Where the samples of the service containers are noted, under the key of each service, for the visit that asked. */
  peaks?: WorkPeaks;
}

/**
 * What a check, a browser check or a capture asks of its services: the services the head names, read in the check's own
 * tree at its commit, and served at the cores of the check at the weight its own container gets. A check on a core
 * slice has the weight of a check; one with none (a capture, or cores unknown) has the weight of any other sandbox.
 */
export function checkServicesInput(at: {
  key: string;
  step: string;
  attemptId: string;
  prepared: PreparedEnvironment;
  mount: SandboxMount;
  cpuSlice: CpuSlice | null;
  /** The start of the check's place, which its service containers are counted under. */
  start?: string;
  /** Where the samples of the service containers are noted for the visit. */
  peaks?: WorkPeaks;
  /** The services to start, from `selectedServices`. Without it, all of them. */
  selected?: string[];
}): ServicesInput {
  const { key, step, attemptId, prepared, mount, cpuSlice, start, peaks, selected } = at;
  return {
    key,
    step,
    attemptId,
    services: prepared.services?.config,
    repo: { path: mount.hostPath, commit: prepared.services?.commit ?? '' },
    served: { cpuSlice, cpuShares: cpuSlice ? CHECK_CPU_SHARES : SANDBOX_CPU_SHARES },
    ...(start !== undefined ? { start } : {}),
    ...(peaks ? { peaks } : {}),
    ...(selected ? { selected } : {}),
  };
}

/**
 * The need of a start and of the services beside it, summed: the services take memory and no cores of their own. The
 * keys are loaded before, so it sends no query. `writes` tells that the start's own work writes code, which picks the starting value of an agent that has no kept visit yet.
 */
export function needWithServices(
  needs: Pick<KeptNeedsRepository, 'need'>,
  own: WorkKey,
  services: WorkKey[],
  writes: boolean,
): WorkNeed {
  const { memoryBytes, cpus } = needs.need(own, writes);
  return {
    memoryBytes: services.reduce((sum, key) => sum + needs.need(key, false).memoryBytes, memoryBytes),
    cpus,
  };
}

/** The names of the services a prepared environment starts beside a check: the hosts `screens.url` may name. */
export function serviceNames(prepared: PreparedEnvironment): string[] {
  return Object.keys(prepared.services?.config.use ?? {});
}

/**
 * The services a check's entry selects: the names of `services` it lists that `use` still holds, or all of `use` when
 * the entry has no `services` key. A name the head has dropped from `use` is not selected.
 */
export function selectedServices(prepared: PreparedEnvironment, entry?: CheckEntry): string[] {
  const names = serviceNames(prepared);
  const listed = typeof entry === 'object' ? entry.services : undefined;
  return listed === undefined ? names : names.filter((name) => listed.includes(name));
}
