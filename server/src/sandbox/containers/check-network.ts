import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { EGRESS_CONTAINER, type Egress } from './egress';

type Docker = (args: string[], timeoutMs?: number) => Promise<string>;

const PREFIX = 'swarmloop-check-';
/** The name of a check network: the launch guard accepts exactly this shape for a container's `--network`. */
export const CHECK_NETWORK_PATTERN = /^swarmloop-check-[A-Za-z0-9][A-Za-z0-9._-]*-\d+$/;

export interface CheckNetwork {
  name: string;
  /** The address a container has on this network. */
  addressOf(container: string): Promise<string>;
}

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * One internal docker network per call, with no route out. The egress proxy is connected to it for the call, so it
 * is the only thing that reaches the containers on it, and the network is removed when the call ends, also on failure.
 */
export class CheckNetworks {
  private counter = 0;

  constructor(
    private readonly deps: {
      docker: Docker;
      /** The egress proxy, or null when SANDBOX_EGRESS=open. */
      egress: () => Egress | null;
    },
  ) {}

  async withNetwork<T>(key: string, use: (network: CheckNetwork) => Promise<T>): Promise<T> {
    const egress = this.deps.egress();
    if (!egress) {
      throw new SwarmloopError('a screen capture needs the egress proxy: set SANDBOX_EGRESS to proxy');
    }
    await egress.ensure();
    await this.removeLeftovers(key);
    this.counter += 1;
    const name = `${PREFIX}${key}-${this.counter}`;
    await this.deps.docker(['network', 'create', '--internal', name]);
    try {
      await this.deps.docker(['network', 'connect', name, EGRESS_CONTAINER]);
      return await use({ name, addressOf: (container) => this.addressOf(name, container) });
    } finally {
      await this.drop(name);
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

  /** Networks of this key that a server which died mid-call left behind. */
  private async removeLeftovers(key: string): Promise<void> {
    const listed = await this.deps
      .docker(['network', 'ls', '--filter', `name=${PREFIX}${key}-`, '--format', '{{.Name}}'])
      .catch(() => '');
    const own = new RegExp(`^${escaped(PREFIX + key)}-\\d+$`);
    for (const name of listed.split('\n').filter((line) => own.test(line.trim()))) {
      await this.drop(name.trim());
    }
  }

  /** The way out of a call: nothing here may fail the call or stop the next one from running. */
  private async drop(name: string): Promise<void> {
    await this.deps.docker(['network', 'disconnect', '--force', name, EGRESS_CONTAINER]).catch(() => '');
    await this.deps.docker(['network', 'rm', name]).catch(() => '');
  }
}
