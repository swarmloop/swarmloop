import { Logger } from '@nestjs/common';
import { chownSync, mkdirSync, readdirSync } from 'fs';
import { join } from 'path';
import { untilSignal } from '../../core/errors/halted-runs';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import { haltSignal } from '../../core/runtime/halt-scope';
import { imageMissing, imageName } from '../images/image-resolver';
import { dropExpired, removePolicyFile, writeAddressLease, writeDoorFile, type LeaseFiles } from './leases/lease-files';
import { RenderLeases } from './leases/render-leases';
import { networkContainers } from './network-containers';
import {
  ARGS_LABEL,
  EGRESS_CONTAINER,
  EGRESS_IP,
  EGRESS_NETWORK,
  LEASE_PORT_FIRST,
  LEASE_PORT_LAST,
  RENDER_PROXY_IP,
  proxyRunArgs,
} from './proxy/run-args';

export { EGRESS_CONTAINER, EGRESS_IP, EGRESS_NETWORK, RENDER_PROXY_IP } from './proxy/run-args';

export const EGRESS_SUBNET = '198.18.0.0/16';
/** The internal network the renderer shares with the server (compose.yml names it and the two addresses). */
export const RENDER_NETWORK = 'swarmloop-render';
const LEASE_PORTS = Array.from({ length: LEASE_PORT_LAST - LEASE_PORT_FIRST + 1 }, (_, at) => LEASE_PORT_FIRST + at);
/** The model API on the proxy. A CLI pointed here sends a placeholder key; the proxy sends the real one. */
export const EGRESS_API = `http://${EGRESS_IP}:3129`;
/** The port of the proxy's browser door on a check network. */
export const CDP_DOOR_PORT = 9222;
/** Long enough for the longest step; a policy left by a crashed server expires on its own. */
const POLICY_TTL_MS = 26 * 60 * 60_000;
/** Time between writing a policy and its container joining the network, with room for a slow image pull. */
const POLICY_GRACE_MS = 10 * 60_000;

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

  /**
   * Checked before every lease, so a proxy that was removed or stopped comes back for the next step. The setup is shared
   * and goes on when a caller's signal aborts; only this caller stops waiting for it.
   */
  ensure(signal?: AbortSignal): Promise<void> {
    this.ready ??= this.setUp()
      .then(() => this.joinRenderNetwork())
      .finally(() => {
        this.ready = null;
      });
    return untilSignal(this.ready, signal);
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
  async openCdpDoor(
    door: { door: string; target: string },
    signal: AbortSignal | undefined = haltSignal(),
  ): Promise<{ release: () => void }> {
    await this.ensure(signal);
    await untilSignal(this.dropStale(), signal);
    return writeDoorFile(this.files(), 'cdp-', door.door, door.target, this.deps.now(), POLICY_TTL_MS);
  }

  /**
   * The call door of one step's or check's network: the proxy's address on it (`door`) leads to the handler of that
   * call's services at the given address, written as host:port, until released or expired.
   */
  async openServiceDoor(
    door: { door: string; target: string },
    signal: AbortSignal | undefined = haltSignal(),
  ): Promise<{ release: () => void }> {
    await this.ensure(signal);
    await untilSignal(this.dropStale(), signal);
    return writeDoorFile(this.files(), 'call-', door.door, door.target, this.deps.now(), POLICY_TTL_MS);
  }

  /**
   * A lease for a client with no address of its own, such as the renderer's browser, keyed by a port of the proxy on the
   * render network: the proxy URL to give the browser context. Waits while every port is held, and a halt ends that
   * wait. The proxy logs each request of the lease; release returns that log and removes the lease. The lease carries
   * the render's font files (`fonts`, server-side paths): the proxy answers a request for one from the lease's copy, and
   * release removes it.
   */
  async leasePort(
    policy: {
      hosts: string[];
      run: string;
      fonts?: string[];
    },
    signal: AbortSignal | undefined = haltSignal(),
  ): Promise<{ proxy: string; release: () => string }> {
    await this.ensure(signal);
    await untilSignal(this.dropStale(), signal);
    return this.renderLeases.lease(this.files(), policy, this.deps.now(), POLICY_TTL_MS, signal);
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
    await this.deps.docker(['rm', '-f', '-v', EGRESS_CONTAINER]).catch(() => '');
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
    const containers = await networkContainers(this.deps.docker, RENDER_NETWORK);
    if (!containers || Object.values(containers).some((item) => item.Name === EGRESS_CONTAINER)) {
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
