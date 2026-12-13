import { Logger } from '@nestjs/common';
import { chownSync, mkdirSync, readdirSync } from 'fs';
import { join } from 'path';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import { sandboxMount } from '../launch/checks';
import { imageMissing, imageName } from '../images/image-resolver';
import { dropExpired, removePolicyFile, writeAddressLease, writeDoorFile, type LeaseFiles } from './leases/lease-files';
import { RenderLeases } from './leases/render-leases';

/** The internal network every sandbox lives on. It has no route out: the egress proxy is the only way. */
export const EGRESS_NETWORK = 'swarmloop-sandbox';
export const EGRESS_SUBNET = '198.18.0.0/16';
export const EGRESS_IP = '198.18.0.2';
export const EGRESS_CONTAINER = 'swarmloop-egress';
const EGRESS_PROXY = `http://${EGRESS_IP}:3128`;
/**
 * The internal network the renderer shares with the server (compose.yml names it and the two addresses). The proxy
 * joins it at the address below, so the renderer's only way out is the proxy.
 */
export const RENDER_NETWORK = 'swarmloop-render';
export const RENDER_PROXY_IP = '198.19.0.2';
/** The ports of the proxy that name a render lease, each held by one lease at a time. */
const LEASE_PORT_FIRST = 3200;
const LEASE_PORT_LAST = 3231;
const LEASE_PORTS = Array.from({ length: LEASE_PORT_LAST - LEASE_PORT_FIRST + 1 }, (_, at) => LEASE_PORT_FIRST + at);
/** The model API on the proxy. A CLI pointed here sends a placeholder key; the proxy sends the real one. */
export const EGRESS_API = `http://${EGRESS_IP}:3129`;
/** The port of the proxy's browser door on a check network. */
export const CDP_DOOR_PORT = 9222;
/** Long enough for the longest step; a policy left by a crashed server expires on its own. */
const POLICY_TTL_MS = 26 * 60 * 60_000;
/** Time between writing a policy and its container joining the network, with room for a slow image pull. */
const POLICY_GRACE_MS = 10 * 60_000;
/** The label that holds the arguments a proxy was started with. */
const ARGS_LABEL = 'swarmloop.args';

type EgressMode = 'proxy' | 'open';

export interface ApiPolicy {
  upstream: string;
  header: string;
  value: string;
}

export interface EgressPolicy {
  hosts: string[];
  api?: ApiPolicy;
}

interface EgressLease {
  ip: string;
  release: () => void;
}

type Docker = (args: string[], timeoutMs?: number) => Promise<string>;

export function egressMode(value: string | undefined): EgressMode {
  return value === 'open' ? 'open' : 'proxy';
}

/** Proxy settings for every common tool. JVM builds read them from JAVA_TOOL_OPTIONS. */
export function egressEnv(): { name: string; value: string }[] {
  const noProxy = `localhost,127.0.0.1,::1,${EGRESS_IP}`;
  const jvm = [
    `-Dhttp.proxyHost=${EGRESS_IP}`,
    '-Dhttp.proxyPort=3128',
    `-Dhttps.proxyHost=${EGRESS_IP}`,
    '-Dhttps.proxyPort=3128',
    `-Dhttp.nonProxyHosts=localhost|127.0.0.1|${EGRESS_IP}`,
  ].join(' ');
  return [
    { name: 'HTTPS_PROXY', value: EGRESS_PROXY },
    { name: 'HTTP_PROXY', value: EGRESS_PROXY },
    { name: 'https_proxy', value: EGRESS_PROXY },
    { name: 'http_proxy', value: EGRESS_PROXY },
    { name: 'NO_PROXY', value: noProxy },
    { name: 'no_proxy', value: noProxy },
    { name: 'NODE_USE_ENV_PROXY', value: '1' },
    { name: 'JAVA_TOOL_OPTIONS', value: jvm },
  ];
}

export function isLeaseIp(ip: string): boolean {
  const match = /^198\.18\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!match) {
    return false;
  }
  const third = Number(match[1]);
  const fourth = Number(match[2]);
  return third >= 1 && third <= 250 && fourth >= 1 && fourth <= 254;
}

interface EgressDeps {
  docker: Docker;
  /** Where the server keeps the policies. The proxy container gets this directory, and writes request logs in it. */
  policyDir: string;
  /** Resolves a mount of a server folder to the place the Docker daemon finds it: a volume with a subpath, or a path. */
  resolveMount: (mount: SandboxMount) => Promise<SandboxMount>;
  now: () => number;
  /** The unprivileged user the proxy runs as. */
  uid: number;
  /** The user of this process. A root server hands the policies to `uid`; anyone else is `uid` already. */
  own: number;
  /** How long a new proxy may take to listen. */
  startMs?: number;
}

/** The internal network, the proxy container on it, and one policy file per sandbox address. */
export class Egress {
  private ready: Promise<void> | null = null;
  /** Who reads the policies: `uid`, or root when the policy directory cannot be handed over. */
  private reader = 0;
  /** The leases of the renderer. A new server removes the port leases of the one before it. */
  private readonly renderLeases: RenderLeases;

  constructor(private readonly deps: EgressDeps) {
    this.renderLeases = new RenderLeases({ dir: deps.policyDir, address: RENDER_PROXY_IP, ports: LEASE_PORTS });
  }

  /** Checked before every lease, so a proxy that was removed or stopped comes back for the next step. */
  ensure(): Promise<void> {
    this.ready ??= this.setUp()
      .then(() => this.joinRenderNetwork())
      .finally(() => {
        this.ready = null;
      });
    return this.ready;
  }

  /** A free address with its policy written before the container exists, so the first request already has it. */
  async lease(policy: EgressPolicy): Promise<EgressLease> {
    await this.ensure();
    await this.dropStale();
    return writeAddressLease(this.files(), policy, this.deps.now(), POLICY_TTL_MS);
  }

  /**
   * The door of one check network: the proxy's address on it (`door`) leads to the browser at the given address,
   * written as host:port, until released or expired.
   */
  async openCdpDoor(door: { door: string; target: string }): Promise<{ release: () => void }> {
    await this.ensure();
    await this.dropStale();
    return writeDoorFile(this.files(), door.door, door.target, this.deps.now(), POLICY_TTL_MS);
  }

  /**
   * A lease for a client with no address of its own, such as the renderer's browser, keyed by a port of the proxy on the
   * render network: the proxy URL to give the browser context. Waits while every port is held. The proxy logs each
   * request of the lease; release returns that log and removes the lease. The lease carries the render's font files
   * (`fonts`, server-side paths): the proxy answers a request for one from the lease's copy, and release removes it.
   */
  async leasePort(policy: {
    hosts: string[];
    run: string;
    fonts?: string[];
  }): Promise<{ proxy: string; release: () => string }> {
    await this.ensure();
    await this.dropStale();
    return this.renderLeases.lease(this.files(), policy, this.deps.now(), POLICY_TTL_MS);
  }

  private files(): LeaseFiles {
    return { dir: this.deps.policyDir, reader: this.reader, own: this.deps.own };
  }

  /** Drops policies that expired, and those of containers that are gone. */
  private async dropStale(): Promise<void> {
    const idle = dropExpired(this.deps.policyDir, this.deps.now(), POLICY_TTL_MS, POLICY_GRACE_MS);
    if (idle.length === 0) {
      return;
    }
    const attached = await this.attachedAddresses();
    for (const item of idle) {
      if (attached !== null && !attached.has(item.ip)) {
        removePolicyFile(item.file);
      }
    }
  }

  /** The addresses of the containers on the sandbox network, or null when Docker does not say. */
  private async attachedAddresses(): Promise<Set<string> | null> {
    try {
      const raw = await this.deps.docker(['network', 'inspect', '--format', '{{json .Containers}}', EGRESS_NETWORK]);
      const containers = (JSON.parse(raw.trim() || '{}') ?? {}) as Record<string, { IPv4Address?: string }>;
      return new Set(Object.values(containers).map((item) => (item.IPv4Address ?? '').split('/')[0] ?? ''));
    } catch {
      return null;
    }
  }

  private async setUp(): Promise<void> {
    const image = imageName('egress');
    mkdirSync(this.deps.policyDir, { recursive: true, mode: 0o700 });
    this.reader = this.readerOf(this.deps.policyDir);
    await this.ensureNetwork();
    let imageId: string;
    try {
      imageId = (await this.deps.docker(['image', 'inspect', '--format', '{{.Id}}', image])).trim();
    } catch {
      throw imageMissing(image);
    }
    const policies = await this.deps.resolveMount({
      hostPath: this.deps.policyDir,
      containerPath: '/policies',
      readonly: false,
    });
    const { args, label } = proxyRunArgs({ image, imageId, user: this.reader, policies });
    if (await this.proxyUp(label)) {
      return;
    }
    await this.deps.docker(['rm', '-f', EGRESS_CONTAINER]).catch(() => '');
    try {
      await this.deps.docker(args);
      await this.deps.docker(['network', 'connect', 'bridge', EGRESS_CONTAINER]);
    } catch (error) {
      if (await this.proxyUp(label)) {
        return;
      }
      throw new SwarmloopError(`egress proxy cannot start: ${error instanceof Error ? error.message : String(error)}`);
    }
    try {
      await this.listening();
    } catch (error) {
      throw new SwarmloopError(`egress proxy cannot start: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * The proxy joins the render network when compose made it. Without that network (a server outside compose) there is
   * no renderer to serve, so nothing is attached and nothing fails.
   */
  private async joinRenderNetwork(): Promise<void> {
    let raw: string;
    try {
      raw = await this.deps.docker(['network', 'inspect', '--format', '{{json .Containers}}', RENDER_NETWORK]);
    } catch {
      return;
    }
    const containers = (JSON.parse(raw.trim() || '{}') ?? {}) as Record<string, { Name?: string }>;
    if (Object.values(containers).some((item) => item.Name === EGRESS_CONTAINER)) {
      return;
    }
    try {
      await this.deps.docker(['network', 'connect', '--ip', RENDER_PROXY_IP, RENDER_NETWORK, EGRESS_CONTAINER]);
    } catch (error) {
      // Only the renderer needs this network; a sandbox must still start, and the renderer's own outage is a wait.
      new Logger('Egress').warn(
        `the proxy cannot join ${RENDER_NETWORK}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** A sandbox that starts before the proxy listens would find no way out at all. */
  private async listening(): Promise<void> {
    let logs = '';
    for (let waited = 0; waited < (this.deps.startMs ?? 15_000); waited += 200) {
      logs = await this.deps.docker(['logs', EGRESS_CONTAINER]).catch(() => '');
      if ([3128, 3129, CDP_DOOR_PORT, ...LEASE_PORTS].every((port) => logs.includes(`"port":${port}`))) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    const tail = logs.trim().split('\n').slice(-5).join(' ');
    throw new Error(`it does not listen: ${tail || 'no output'} (docker logs ${EGRESS_CONTAINER})`);
  }

  /**
   * Running, started with the arguments this server would start it with now (`expected` is their label), on the
   * sandbox network at its address, and with a way out.
   */
  private async proxyUp(expected: string): Promise<boolean> {
    try {
      const raw = await this.deps.docker([
        'inspect',
        '--format',
        '{{json .State.Running}} {{json .Config.Labels}} {{json .NetworkSettings.Networks}}',
        EGRESS_CONTAINER,
      ]);
      const [running, labels, networks] = splitJson(raw);
      const nets = (networks ?? {}) as Record<string, { IPAddress?: string }>;
      return (
        running === true &&
        (labels as Record<string, string> | null)?.[ARGS_LABEL] === expected &&
        nets[EGRESS_NETWORK]?.IPAddress === EGRESS_IP &&
        nets.bridge !== undefined
      );
    } catch {
      return false;
    }
  }

  /** The proxy never runs as root when the server can hand it the directory. Policies hold keys, so never 0644. */
  private readerOf(dir: string): number {
    if (this.deps.own !== 0) {
      return this.deps.own;
    }
    try {
      chownSync(dir, this.deps.uid, this.deps.uid);
      for (const name of readdirSync(dir)) {
        chownSync(join(dir, name), this.deps.uid, this.deps.uid);
      }
      return this.deps.uid;
    } catch {
      return 0;
    }
  }

  private async ensureNetwork(): Promise<void> {
    let raw: string;
    try {
      raw = await this.deps.docker([
        'network',
        'inspect',
        '--format',
        '{{json .Internal}} {{json .IPAM.Config}}',
        EGRESS_NETWORK,
      ]);
    } catch {
      await this.deps.docker(['network', 'create', '--internal', '--subnet', EGRESS_SUBNET, EGRESS_NETWORK]);
      return;
    }
    const [internal, config] = splitJson(raw);
    const subnets = Array.isArray(config) ? (config as { Subnet?: string }[]).map((item) => item.Subnet) : [];
    if (internal !== true || !subnets.includes(EGRESS_SUBNET)) {
      throw new SwarmloopError(
        `network ${EGRESS_NETWORK} exists but is not internal on ${EGRESS_SUBNET}: remove it with docker network rm ${EGRESS_NETWORK}`,
      );
    }
  }
}

/**
 * The `docker run` arguments of the proxy and their label. The label holds the image id and every argument but
 * itself, so a running proxy is the one this server would start exactly when its label equals this one.
 */
function proxyRunArgs(start: { image: string; imageId: string; user: number; policies: SandboxMount }): {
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

/** `docker inspect --format` with several `json` values separated by spaces. */
function splitJson(raw: string): unknown[] {
  const values: unknown[] = [];
  let rest = raw.trim();
  while (rest !== '') {
    let parsed: unknown;
    let used = 0;
    for (let end = 1; end <= rest.length; end += 1) {
      if (end < rest.length && rest[end] !== ' ') {
        continue;
      }
      try {
        parsed = JSON.parse(rest.slice(0, end));
        used = end;
        break;
      } catch {
        continue;
      }
    }
    if (used === 0) {
      break;
    }
    values.push(parsed);
    rest = rest.slice(used).trim();
  }
  return values;
}
