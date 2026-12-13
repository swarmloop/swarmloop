import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { MODEL_HOSTS, REGISTRIES, SETUP_DOWNLOADS, hostName, hostRefusal, isLocalHost, matchesHost } from './hosts';
import { CHECK_NETWORK_PATTERN } from '../containers/check-network';
import { EGRESS_API, isLeaseIp } from '../containers/egress';
import { assertDaemonPath, assertMount, assertProject, assertStateMount } from './checks';
import type { SandboxLaunch } from './types';
import { RUNTIME_NAMES, runtimeFor } from '../../integrations/agent-runtime/agent-runtime.registry';

/** What a check on a check network may set: the browser and app addresses and the steady clock, seed and zone. */
export const CHECK_NETWORK_ENV = ['SWARMLOOP_CDP_URL', 'SWARMLOOP_APP_URL', 'SWARMLOOP_SEED', 'SWARMLOOP_NOW', 'TZ'];
const MODEL_ENV = new Set(RUNTIME_NAMES.flatMap((name) => runtimeFor(name).credentialNames));
/** Settings a CLI behind the egress proxy may get on top of its placeholder key. */
const EGRESS_ENV: Record<string, (value: string) => boolean> = {
  ANTHROPIC_BASE_URL: (value) => value === EGRESS_API,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: (value) => value === '1',
};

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

/** The `--env` args of a launch: model credentials, egress settings and the names to clear. */
export function envArgs(launch: SandboxLaunch): string[] {
  const args: string[] = [];
  for (const item of launch.env ?? []) {
    const proxied = launch.egress !== undefined && EGRESS_ENV[item.name]?.(item.value) === true;
    const checked = launch.network !== undefined && CHECK_NETWORK_PATTERN.test(launch.network);
    const allowed = MODEL_ENV.has(item.name) || proxied || (checked && CHECK_NETWORK_ENV.includes(item.name));
    if (!allowed || item.value === '' || /[\r\n\0]/.test(item.value)) {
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
