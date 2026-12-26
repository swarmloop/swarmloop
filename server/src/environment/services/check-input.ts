import type { SandboxMount } from '../../core/files/sandbox-mount';
import type { WorkPeaks } from '../../history/visits/work-peaks';
import { CHECK_CPU_SHARES, SANDBOX_CPU_SHARES } from '../../sandbox/launch/launch';
import type { CpuSlice } from '../../sandbox/launch/types';
import type { PreparedEnvironment } from '../project/types';
import type { ServicesInput } from './with-services';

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
}): ServicesInput {
  const { key, step, attemptId, prepared, mount, cpuSlice, start, peaks } = at;
  return {
    key,
    step,
    attemptId,
    services: prepared.services?.config,
    repo: { path: mount.hostPath, commit: prepared.services?.commit ?? '' },
    served: { cpuSlice, cpuShares: cpuSlice ? CHECK_CPU_SHARES : SANDBOX_CPU_SHARES },
    ...(start !== undefined ? { start } : {}),
    ...(peaks ? { peaks } : {}),
  };
}

/** The names of the services a prepared environment starts beside a check: the hosts `screens.url` may name. */
export function serviceNames(prepared: PreparedEnvironment): string[] {
  return Object.keys(prepared.services?.config.use ?? {});
}
