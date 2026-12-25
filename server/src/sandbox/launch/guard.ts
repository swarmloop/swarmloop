import { posix } from 'path';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { MODEL_HOSTS, REGISTRIES, SETUP_DOWNLOADS, hostName, hostRefusal, isLocalHost, matchesHost } from './hosts';
import { CHECK_NETWORK_PATTERN } from '../containers/check-network';
import { EGRESS_API, isLeaseIp } from '../containers/egress';
import { isSafeVolumeMount } from './args';
import { assertDaemonPath, assertMount, assertProject, assertStateMount } from './checks';
import type { SandboxLaunch } from './types';
import {
  CLOCK_PATH,
  SERVICES_URL_ENV,
  SERVICE_NAME,
  isServicesNetworkOf,
  isServicesVolume,
  projectCodePath,
} from './service-names';
import { RUNTIME_NAMES, runtimeFor } from '../../integrations/agent-runtime/agent-runtime.registry';

/** What a check on a check network may set: the browser and app addresses and the steady clock, seed and zone. */
export const CHECK_NETWORK_ENV = ['SWARMLOOP_CDP_URL', 'SWARMLOOP_APP_URL', 'SWARMLOOP_SEED', 'SWARMLOOP_NOW', 'TZ'];
const MODEL_ENV = new Set(RUNTIME_NAMES.flatMap((name) => runtimeFor(name).credentialNames));
/** Settings a CLI behind the egress proxy may get on top of its placeholder key. */
const EGRESS_SETTINGS = RUNTIME_NAMES.flatMap((name) => runtimeFor(name).egressSettings(EGRESS_API));

function assertHostsAllowed(launch: SandboxLaunch): void {
  const manifest = launch.manifestHosts;
  for (const host of manifest?.hosts ?? []) {
    const reason = hostRefusal(host, launch.project?.shell !== undefined ? 'setup' : 'agent', manifest?.origins ?? []);
    if (reason) {
      throw new SwarmloopError(`${host} ${reason}`);
    }
  }
  for (const host of launch.allowHosts) {
    const name = hostName(host);
    const known = REGISTRIES.has(name) || SETUP_DOWNLOADS.has(name) || (manifest?.hosts ?? []).includes(name);
    if (!isLocalHost(name) && !known && ![...MODEL_HOSTS].some((rule) => matchesHost(rule, name))) {
      throw new SwarmloopError(`${name} is a production host`);
    }
  }
}

/** A check network belongs to a project container that has no hosts and no egress address: nothing else may join one. */
function assertCheckNetwork(launch: SandboxLaunch): void {
  if (launch.network === undefined) {
    return;
  }
  if (!CHECK_NETWORK_PATTERN.test(launch.network) || !launch.project || launch.allowHosts.length > 0 || launch.egress) {
    throw new SwarmloopError('sandbox network is not allowed');
  }
}

/** The services network of this launch's own run and step, joined beside the egress address and nothing else. */
function ownServicesNetwork(launch: SandboxLaunch): boolean {
  const network = launch.project?.services?.network;
  return (
    network !== undefined &&
    launch.egress !== undefined &&
    launch.network === undefined &&
    isServicesNetworkOf(network, launch.runKey, launch.step)
  );
}

/** True for a services volume of `network` at the one path it may have: a copy at its service's path, the clock at its folder. */
function isOwnServicesVolume(volume: { volume: string; containerPath: string }, network: string): boolean {
  const code = `${network}-code-`;
  if (!isServicesVolume(volume.volume) || !isSafeVolumeMount(volume.volume, volume.containerPath)) {
    return false;
  }
  if (volume.volume === `${network}-clock`) {
    return volume.containerPath === posix.dirname(CLOCK_PATH);
  }
  return volume.volume.startsWith(code) && volume.containerPath === projectCodePath(volume.volume.slice(code.length));
}

/**
 * The services of a project: a services network only for the launch's own run and step beside its egress address,
 * hosts that are a service name or an address, and volumes of the network the launch is on.
 */
function assertServices(launch: SandboxLaunch): void {
  const services = launch.project?.services;
  if (!services) {
    return;
  }
  if (services.network !== undefined && !ownServicesNetwork(launch)) {
    throw new SwarmloopError('sandbox network is not allowed');
  }
  if (services.hosts.some((host) => !SERVICE_NAME.test(host) && !/^\d{1,3}(\.\d{1,3}){3}$/.test(host))) {
    throw new SwarmloopError('sandbox services host is not allowed');
  }
  const network = services.network ?? launch.network;
  if (services.volumes.some((volume) => network === undefined || !isOwnServicesVolume(volume, network))) {
    throw new SwarmloopError('sandbox mount is not allowed');
  }
}

/** Refuses a launch that would run as root, mount what it must not, or reach a host it must not. */
export function assertLaunchAllowed(launch: SandboxLaunch, home: string): void {
  if (launch.userId <= 0) {
    throw new SwarmloopError('sandbox user is root');
  }
  if (launch.mounts.length === 0) {
    throw new SwarmloopError('sandbox mount is missing');
  }
  assertHostsAllowed(launch);
  assertCheckNetwork(launch);
  assertServices(launch);
  if (launch.egress && !isLeaseIp(launch.egress.ip)) {
    throw new SwarmloopError('sandbox address is not allowed');
  }
  for (const mount of launch.mounts) {
    assertMount(mount, home, launch.workRoots, launch.emptyWork);
  }
  if (launch.stateMount) {
    assertStateMount(launch.stateMount, home);
  } else if (launch.statePath) {
    assertDaemonPath(launch.statePath, home);
  }
  if (launch.project) {
    assertProject(launch.project, launch.command, home);
  }
}

/** Whether a launch may set `item`: a model credential, an egress setting, or an address of the step's or check's own network. */
function envAllowed(item: { name: string; value: string }, launch: SandboxLaunch): boolean {
  const proxied =
    launch.egress !== undefined &&
    EGRESS_SETTINGS.some((setting) => setting.name === item.name && setting.value === item.value);
  const checked = launch.network !== undefined && CHECK_NETWORK_PATTERN.test(launch.network);
  const reachable = checked || ownServicesNetwork(launch);
  return (
    MODEL_ENV.has(item.name) ||
    proxied ||
    (checked && CHECK_NETWORK_ENV.includes(item.name)) ||
    (reachable && item.name === SERVICES_URL_ENV)
  );
}

/** The `--env` args of a launch: model credentials, egress settings, the services' address and the names to clear. */
export function envArgs(launch: SandboxLaunch): string[] {
  const args: string[] = [];
  for (const item of [...(launch.env ?? []), ...(launch.project?.services?.env ?? [])]) {
    if (!envAllowed(item, launch) || item.value === '' || /[\r\n\0]/.test(item.value)) {
      throw new SwarmloopError('sandbox env is not allowed');
    }
    args.push('--env', `${item.name}=${item.value}`);
  }
  for (const name of launch.unsetEnv ?? []) {
    if (!/^[A-Z_][A-Z0-9_]*$/.test(name)) {
      throw new SwarmloopError('sandbox env is not allowed');
    }
    args.push('--env', `${name}=`);
  }
  return args;
}
