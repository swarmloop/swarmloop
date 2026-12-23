import { Logger } from '@nestjs/common';
import type { DockerRunner } from '../containers/run-containers';
import { RENDER_NETWORK } from '../containers/egress';
import { networkContainers } from '../containers/network-containers';
import { coreListText } from './core-slices';

/**
 * The cores the one renderer's browser runs on: the cores browser checks hold while any is held, else all of Docker's
 * cores. The renderer is the container on the render network at the host of its CDP address. Every write sets the
 * whole wanted set and the writes go one after another, so a pin that a crash left is corrected by the next one.
 */
export class RendererCores {
  private readonly logger = new Logger(RendererCores.name);
  private writes: Promise<void> = Promise.resolve();

  constructor(
    private readonly docker: () => DockerRunner,
    private readonly host: string | undefined,
  ) {}

  /** Runs the renderer on `held`, or on all `cpus` cores when none is held. Never rejects: a hold never fails a check. */
  pin(held: ReadonlySet<number>, cpus: number | undefined): Promise<void> {
    const write = this.writes.then(() => this.write(held, cpus));
    this.writes = write;
    return write;
  }

  private async write(held: ReadonlySet<number>, cpus: number | undefined): Promise<void> {
    const cores = held.size > 0 ? [...held] : Array.from({ length: cpus ?? 0 }, (_, core) => core);
    if (!this.host || cores.length === 0) return;
    try {
      const id = await this.rendererId(this.host);
      if (id) await this.docker()(['update', '--cpuset-cpus', coreListText({ cores }), id]);
    } catch (error) {
      this.logger.warn(`the renderer's cores were not set: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async rendererId(host: string): Promise<string | undefined> {
    // A server outside compose has no render network: there is no renderer to set.
    const containers = await networkContainers(this.docker(), RENDER_NETWORK);
    if (!containers) return undefined;
    return Object.entries(containers).find(
      ([, item]) => item.IPv4Address?.startsWith(`${host}/`) || item.Name === host,
    )?.[0];
  }
}
