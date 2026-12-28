import type { SandboxMount } from '../../core/files/sandbox-mount';
import type { CheckNetworks } from '../../sandbox/containers/check-network';
import type { ProjectLaunch } from '../../sandbox/launch/launch';
import type { CpuSlice } from '../../sandbox/launch/types';
import type { CheckOutcome, EnvironmentInput, PreparedEnvironment } from '../project/types';
import { checkServicesInput, selectedServices } from '../services/check-input';
import { ServicesFailed } from '../services/failed';
import type { CheckEntry } from '../image/manifest-types';
import type { ProjectServices } from '../services/with-services';

/** What a command runs beside: the check network its services are on, and the launch of its services. */
interface BesideServices {
  network: string;
  services: NonNullable<ProjectLaunch['services']>;
}

/** The services and the check network a command with services runs on. Without either, a check runs as any check. */
interface BesideServicesDeps {
  services?: Pick<ProjectServices, 'withServices'>;
  networks?: Pick<CheckNetworks, 'withNetwork'>;
}

/**
 * Runs `run` with the services the check's entry selects, started on a check network of its own, inside the place the
 * caller holds: the check and its services are one start and the services take no cores of their own. Without services,
 * or with none selected, it calls `run()` and opens no network. A service that does not start is a failed command with
 * its message, as a command that exits with a code is.
 */
export async function besideServices(
  deps: BesideServicesDeps,
  input: EnvironmentInput,
  attemptId: string,
  at: {
    prepared: PreparedEnvironment;
    mount: SandboxMount;
    cpuSlice?: CpuSlice | null;
    start?: string;
    entry?: CheckEntry;
  },
  run: (on?: BesideServices) => Promise<CheckOutcome>,
): Promise<CheckOutcome> {
  const { services, networks } = deps;
  const selected = selectedServices(at.prepared, at.entry);
  if (!at.prepared.services || !services || !networks || selected.length === 0) {
    return run();
  }
  const { key, step, peaks } = input;
  try {
    return await networks.withNetwork(key, input.runtime, (network) =>
      services.withServices(
        {
          ...checkServicesInput({ key, step, attemptId, peaks, ...at, cpuSlice: at.cpuSlice ?? null, selected }),
          network,
        },
        (scope) => run(scope && { network: network.name, services: scope.launch }),
      ),
    );
  } catch (error) {
    if (error instanceof ServicesFailed) {
      return { exitCode: 1, tail: error.message, servicesFailed: error.service ?? at.prepared.services.config.compose };
    }
    throw error;
  }
}
