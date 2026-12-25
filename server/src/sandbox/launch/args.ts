import { SwarmloopError } from '../../core/errors/swarmloop-error';
import type { SandboxLaunch } from './types';
import { sandboxMount } from './checks';
import { EGRESS_IP, EGRESS_NETWORK } from '../containers/egress';
import { egressEnv } from '../containers/proxy/egress-env';

export const CLI_ROOT = '/opt/swarmloop';
const CLI_CERTS = `${CLI_ROOT}/certs/ca-certificates.crt`;

export function projectImageArgs(args: string[], launch: SandboxLaunch): void {
  const project = launch.project;
  if (!project) {
    return;
  }
  const repositories = launch.mounts.filter((mount) => mount.containerPath.endsWith('/.git'));
  if (repositories.length > 0) {
    args.push('--env', `GIT_CONFIG_COUNT=${repositories.length}`, '--env', 'GIT_OPTIONAL_LOCKS=0');
    repositories.forEach((mount, index) => {
      args.push('--env', `GIT_CONFIG_KEY_${index}=safe.directory`);
      args.push('--env', `GIT_CONFIG_VALUE_${index}=${mount.containerPath.slice(0, -5)}`);
    });
  }
  for (const cache of project.caches) {
    args.push('--mount', sandboxMount(cache));
  }
  args.push('--mount', `type=volume,src=${project.cliVolume},dst=${CLI_ROOT},readonly=true`);
  args.push('--env', 'HOME=/home/sandbox', '--env', `PATH=${CLI_ROOT}/bin:${project.path}`);
  args.push('--env', `NODE_EXTRA_CA_CERTS=${CLI_CERTS}`);
  if (project.certFile) {
    args.push('--env', `SSL_CERT_FILE=${CLI_CERTS}`);
  }
}

/**
 * True when a volume name and a container path hold only characters that cannot end a field of a `--mount` text.
 * Docker reads `--mount` as comma-separated `key=value` fields and the last of a repeated key wins, so a comma
 * in a path could turn a volume mount into a bind mount of a host path.
 */
export function isSafeVolumeMount(volume: string, containerPath: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(volume) && /^\/[A-Za-z0-9_.@+/-]*$/.test(containerPath);
}

/** The `--mount` text of a services volume. A name can be longer than sandboxMount takes, so it has its own check. */
export function serviceVolumeMount(volume: string, containerPath: string, readonly: boolean): string {
  if (!isSafeVolumeMount(volume, containerPath)) {
    throw new SwarmloopError('sandbox mount is not allowed');
  }
  return `type=volume,src=${volume},dst=${containerPath},readonly=${readonly}`;
}

/** The mounts of a project container's services volumes: the throwaway copies and the clock file, writable. */
export function servicesVolumeArgs(launch: SandboxLaunch): string[] {
  return (launch.project?.services?.volumes ?? []).flatMap((item) => [
    '--mount',
    serviceVolumeMount(item.volume, item.containerPath, false),
  ]);
}

/** An agent step's two networks: the egress one with its address and DNS, then the services network. Docker needs `name=,ip=`. */
function egressNetworkArgs(ip: string, servicesNetwork: string | undefined): string[] {
  // Names are resolved by the proxy. Docker before 25.0.5 forwards DNS from internal networks (CVE-2024-29018),
  // so the resolver is the proxy's address, where nothing answers on port 53: a lookup fails at once on any engine.
  if (servicesNetwork === undefined) {
    return ['--network', EGRESS_NETWORK, '--ip', ip, '--dns', EGRESS_IP];
  }
  return ['--network', `name=${EGRESS_NETWORK},ip=${ip}`, '--dns', EGRESS_IP, '--network', servicesNetwork];
}

export function egressProxyArgs(args: string[], launch: SandboxLaunch, network: string | null): void {
  if (launch.egress) {
    args.push(...egressNetworkArgs(launch.egress.ip, launch.project?.services?.network));
    for (const item of egressEnv(launch.project?.services?.hosts ?? [])) {
      args.push('--env', `${item.name}=${item.value}`);
    }
  } else if (launch.network !== undefined) {
    args.push('--network', launch.network);
  } else if (network === null) {
    args.push('--network', 'none');
  } else {
    args.push('--network', network);
    if (network === 'swarmloop-local') {
      args.push('--add-host', 'host.docker.internal:host-gateway');
    }
  }
}
