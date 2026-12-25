import type { SandboxMount } from '../../../core/files/sandbox-mount';
import { sandboxMount } from '../../launch/checks';

/** The internal network every sandbox lives on. It has no route out: the egress proxy is the only way. */
export const EGRESS_NETWORK = 'swarmloop-sandbox';
export const EGRESS_IP = '198.18.0.2';
export const EGRESS_CONTAINER = 'swarmloop-egress';
/**
 * The internal network the renderer shares with the server (compose.yml names it and the two addresses). The proxy
 * joins it at the address below, so the renderer's only way out is the proxy.
 */
export const RENDER_PROXY_IP = '198.19.0.2';
/** The ports of the proxy that name a render lease, each held by one lease at a time. */
export const LEASE_PORT_FIRST = 3200;
export const LEASE_PORT_LAST = 3231;
/** The label that holds the arguments a proxy was started with. */
export const ARGS_LABEL = 'swarmloop.args';

/**
 * The `docker run` arguments of the proxy and their label. The label holds the image id and every argument but
 * itself, so a running proxy is the one this server would start exactly when its label equals this one.
 */
export function proxyRunArgs(start: { image: string; imageId: string; user: number; policies: SandboxMount }): {
  args: string[];
  label: string;
} {
  const options = [
    'run',
    '-d',
    '--name',
    EGRESS_CONTAINER,
    '--restart',
    'unless-stopped',
    '--user',
    `${start.user}:${start.user}`,
    '--read-only',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    '--pids-limit',
    '256',
    '--memory',
    '512m',
    '--log-opt',
    'max-size=10m',
    '--log-opt',
    'max-file=3',
    '-e',
    `EGRESS_LEASE_PORTS=${LEASE_PORT_FIRST}-${LEASE_PORT_LAST}`,
    '-e',
    `EGRESS_RENDER_ADDRESS=${RENDER_PROXY_IP}`,
    // The proxy writes the request log of a port lease next to its policy, so the mount is writable.
    '--mount',
    sandboxMount(start.policies),
    '--network',
    EGRESS_NETWORK,
    '--ip',
    EGRESS_IP,
  ];
  const label = JSON.stringify([start.imageId, ...options, start.image]);
  return { args: [...options, '--label', `${ARGS_LABEL}=${label}`, start.image], label };
}
