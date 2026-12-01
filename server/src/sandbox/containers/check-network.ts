import { SwarmloopError } from '../../core/errors/swarmloop-error';
import type { RuntimeName } from '../../integrations/agent-runtime/agent-runtime';
import { EGRESS_CONTAINER, type Egress } from './egress';

type Docker = (args: string[], timeoutMs?: number) => Promise<string>;

const PREFIX = 'swarmloop-check-';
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

  async withNetwork<T>(key: string, runtime: RuntimeName, use: (network: CheckNetwork) => Promise<T>): Promise<T> {
    const egress = this.deps.egress();
    if (!egress) {
      throw new SwarmloopError(
        'a screen capture and a browser check need the egress proxy: set SANDBOX_EGRESS to proxy',
      );
    }
    await egress.ensure();
    await this.removeLeftovers(key);
    this.counter += 1;
    const name = `${PREFIX}${key}-${this.counter}`;
    this.live.add(name);
    const ready = () => this.deps.ready(runtime);
    try {
      await this.deps.docker(['network', 'create', '--internal', name]).catch(async (error: unknown) => {
        throw await dockerFailure(ready, `docker network create ${name}`, error);
      });
      await this.deps.docker(['network', 'connect', name, EGRESS_CONTAINER]).catch(async (error: unknown) => {
        throw await dockerFailure(ready, `docker network connect ${name} ${EGRESS_CONTAINER}`, error);
      });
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

  /** Networks of this key that a server which died mid-call left behind, never one a call of this server still uses. */
  private async removeLeftovers(key: string): Promise<void> {
    const listed = await this.deps
      .docker(['network', 'ls', '--filter', `name=${PREFIX}${key}-`, '--format', '{{.Name}}'])
      .catch(() => '');
    const own = new RegExp(`^${escaped(PREFIX + key)}-\\d+$`);
    const names = listed.split('\n').map((line) => line.trim());
    for (const name of names.filter((line) => own.test(line) && !this.live.has(line))) {
      await this.drop(name);
    }
  }

  /** The way out of a call: nothing here may fail the call or stop the next one from running. */
  private async drop(name: string): Promise<void> {
    await this.deps.docker(['network', 'disconnect', '--force', name, EGRESS_CONTAINER]).catch(() => '');
    await this.deps.docker(['network', 'rm', name]).catch(() => '');
  }
}
