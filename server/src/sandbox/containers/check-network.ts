import { untilSignal } from '../../core/errors/halted-runs';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { haltSignal } from '../../core/runtime/halt-scope';
import type { RuntimeName } from '../../integrations/agent-runtime/agent-runtime';
import { SERVICES_LABEL } from '../launch/service-names';
import { EGRESS_CONTAINER, type Egress } from './egress';

type Docker = (args: string[], timeoutMs?: number) => Promise<string>;

const CHECK_PREFIX = 'swarmloop-check-';
/** The name of a check network: the launch guard accepts exactly this shape for a container's `--network`. */
export const CHECK_NETWORK_PATTERN = /^swarmloop-check-[A-Za-z0-9][A-Za-z0-9._-]*-\d+$/;

export interface CheckNetwork {
  name: string;
  /** The egress proxy joined to this network: it opens the door a check reaches its browser through. */
  egress: Egress;
  /** The address a container has on this network. */
  addressOf(container: string): Promise<string>;
  /** The egress proxy's address on this network: where its browser door listens. */
  egressAddress(): Promise<string>;
}

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The error of a docker command that failed. It asks docker whether it answers: when it does not, `ready` throws the
 * docker outage (a wait). When it does, the failure is the command's own, and the error names the command.
 */
export async function dockerFailure(
  ready: () => Promise<void>,
  command: string,
  error: unknown,
): Promise<SwarmloopError> {
  await ready();
  const reason = error instanceof Error ? error.message : String(error);
  return new SwarmloopError(`${command} failed: ${reason}`);
}

/**
 * One internal docker network per call, with no route out. The egress proxy is connected to it for the call, so it
 * is the only thing that reaches the containers on it, and the network is removed when the call ends, also on failure.
 */
export class CheckNetworks {
  private counter = 0;
  /** The networks of calls of this server that have not ended: a sweep never touches them. */
  private readonly live = new Set<string>();

  constructor(
    private readonly deps: {
      docker: Docker;
      /** The egress proxy, or null when SANDBOX_EGRESS=open. */
      egress: () => Egress | null;
      /** Throws the docker outage when docker does not answer for this runtime. */
      ready: (runtime: RuntimeName) => Promise<void>;
    },
  ) {}

  /**
   * `prefix` names the network: a check's by default, an agent step's services network with its own prefix. A halt of
   * `signal` ends the waits before the network exists, and ends the call once it does, before `use` starts; the network
   * is dropped either way. The docker calls that create and connect it are not cut.
   */
  async withNetwork<T>(
    key: string,
    runtime: RuntimeName,
    use: (network: CheckNetwork) => Promise<T>,
    prefix = CHECK_PREFIX,
    signal: AbortSignal | undefined = haltSignal(),
  ): Promise<T> {
    const egress = this.deps.egress();
    if (!egress) {
      throw new SwarmloopError(
        'project services, a screen capture and a browser check need the egress proxy: set SANDBOX_EGRESS to proxy',
      );
    }
    await egress.ensure(signal);
    await untilSignal(this.removeLeftovers(key, prefix), signal);
    signal?.throwIfAborted();
    this.counter += 1;
    const name = `${prefix}${key}-${this.counter}`;
    this.live.add(name);
    const ready = () => this.deps.ready(runtime);
    try {
      await this.deps.docker(['network', 'create', '--internal', name]).catch(async (error: unknown) => {
        signal?.throwIfAborted();
        throw await dockerFailure(ready, `docker network create ${name}`, error);
      });
      signal?.throwIfAborted();
      await this.deps.docker(['network', 'connect', name, EGRESS_CONTAINER]).catch(async (error: unknown) => {
        signal?.throwIfAborted();
        throw await dockerFailure(ready, `docker network connect ${name} ${EGRESS_CONTAINER}`, error);
      });
      signal?.throwIfAborted();
      return await use({
        name,
        egress,
        addressOf: (container) => this.addressOf(name, container),
        egressAddress: () => this.addressOf(name, EGRESS_CONTAINER),
      });
    } finally {
      await this.drop(name);
      this.live.delete(name);
    }
  }

  private async addressOf(network: string, container: string): Promise<string> {
    const format = `{{(index .NetworkSettings.Networks ${JSON.stringify(network)}).IPAddress}}`;
    const address = (await this.deps.docker(['inspect', '--format', format, container])).trim();
    if (address === '') {
      throw new SwarmloopError(`${container} has no address on ${network}`);
    }
    return address;
  }

  /**
   * What this key's calls of a server that died left behind, never one a call of this server still uses: the networks,
   * and the containers and volumes of services that carry the label of such a network, also when the network is gone.
   */
  private async removeLeftovers(key: string, prefix: string): Promise<void> {
    const own = new RegExp(`^${escaped(prefix + key)}-\\d+$`);
    const networks = await this.listed(['network', 'ls', '--filter', `name=${prefix}${key}-`, '--format', '{{.Name}}']);
    const containers = await this.labelled(['ps', '-a'], '.Names');
    const volumes = await this.labelled(['volume', 'ls'], '.Name');
    const labels = [...containers, ...volumes].map(([, network]) => network);
    const dead = new Set([...networks, ...labels].filter((name) => own.test(name) && !this.live.has(name)));
    for (const name of dead) {
      for (const [container] of containers.filter(([, network]) => network === name)) {
        await this.deps.docker(['rm', '-f', '-v', container]).catch(() => '');
      }
      for (const [volume] of volumes.filter(([, network]) => network === name)) {
        await this.deps.docker(['volume', 'rm', volume]).catch(() => '');
      }
      await this.drop(name);
    }
  }

  /** The lines of a docker listing; a listing that fails is empty, as the sweep never fails a call. */
  private async listed(args: string[]): Promise<string[]> {
    const text = await this.deps.docker(args).catch(() => '');
    return text.split('\n').map((line) => line.trim());
  }

  /** What a listing holds with the services label: each name with the network its label names. */
  private async labelled(listing: string[], nameField: string): Promise<[string, string][]> {
    const format = `{{${nameField}}}\t{{.Label "${SERVICES_LABEL}"}}`;
    const lines = await this.listed([...listing, '--filter', `label=${SERVICES_LABEL}`, '--format', format]);
    return lines.map((line): [string, string] => {
      const [name = '', network = ''] = line.split('\t');
      return [name, network];
    });
  }

  /** The way out of a call: nothing here may fail the call or stop the next one from running. */
  private async drop(name: string): Promise<void> {
    await this.deps.docker(['network', 'disconnect', '--force', name, EGRESS_CONTAINER]).catch(() => '');
    await this.deps.docker(['network', 'rm', name]).catch(() => '');
  }
}
