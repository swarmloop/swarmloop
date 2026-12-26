import { Logger } from '@nestjs/common';
import { readDefaultSettings } from '../../config/env/load-env';
import { nextTryAt } from '../../contract/states/waits';
import { SystemClock } from '../../core/clock';
import type { Clock } from '../../core/clock';
import { backgroundWork } from '../../core/runtime/background-work';
import type { DockerRunner } from '../containers/run-containers';
import { RENDER_NETWORK } from '../containers/egress';
import { networkContainers } from '../containers/network-containers';
import { coreListText } from './core-slices';

type NetworkContainers = NonNullable<Awaited<ReturnType<typeof networkContainers>>>;

/** What a try found: it is done, or it is tried again at the next try of an outage, with the reason when docker was seen failing. */
type Outcome = { again: false } | { again: true; reason: string | undefined };
const DONE: Outcome = { again: false };

/**
 * One try of a write: the turn of the latest pin it belongs to, whether it is a retry that no check waits on, and
 * whether it has sent its `docker update`.
 */
interface Attempt {
  turn: number;
  retried: boolean;
  updated: boolean;
}

/**
 * The cores the one renderer's browser runs on: the cores browser checks hold while any is held, else all of Docker's
 * cores. The renderer is the container on the render network at the host of its CDP address. Every write sets the
 * whole wanted set and the writes of the pins go one after another, so a pin that a crash left is corrected by the
 * next one. A write that docker may not have applied is tried again at the next try of a docker outage, with the
 * cores wanted then. A retry is off the pins' queue, so a hold or release never waits on it, and a newer pin takes
 * its place. The writes are the work of one owner that the close waits for.
 */
export class RendererCores {
  private readonly logger = new Logger(RendererCores.name);
  private readonly work = backgroundWork.owner('RendererCores');
  private readonly clock: Clock;
  private readonly everyMs: number;
  private retry: NodeJS.Timeout | undefined;
  private turn = 0;
  private failing = false;
  private closing = false;

  constructor(
    private readonly docker: () => DockerRunner,
    private readonly host: string | undefined,
    options: { clock?: Clock; everyMs?: number } = {},
  ) {
    this.clock = options.clock ?? new SystemClock();
    this.everyMs = options.everyMs ?? Number(readDefaultSettings().RECONCILE_MS);
  }

  /**
   * Runs the renderer on `held`, or on all the cores `cpus` reads when none is held. `held` is the caller's live set,
   * read when the write runs. Never rejects: a hold never fails a check.
   */
  pin(held: ReadonlySet<number>, cpus: () => Promise<number | undefined>): Promise<void> {
    clearTimeout(this.retry);
    this.turn += 1;
    const attempt = { turn: this.turn, retried: false, updated: false };
    return this.work.queue(() => this.write(held, cpus, attempt)).catch((error) => this.refused(error));
  }

  /** Stops the waiting try, waits for a write in progress and refuses later pins. */
  async close(): Promise<void> {
    this.closing = true;
    clearTimeout(this.retry);
    await this.work.close();
  }

  private refused(error: unknown): void {
    this.logger.debug(`the renderer's cores were not written: ${errorText(error)}`);
  }

  private async write(
    held: ReadonlySet<number>,
    cpus: () => Promise<number | undefined>,
    attempt: Attempt,
  ): Promise<void> {
    if (!this.host) return;
    const outcome = await this.apply(this.host, held, cpus, attempt).catch((error): Outcome => ({
      again: true,
      reason: errorText(error),
    }));
    if (attempt.turn !== this.turn) {
      // A newer pin owns the next try. A retry's update may land after that pin's own update: write once more, after both.
      if (attempt.retried && attempt.updated) void this.pin(held, cpus);
      return;
    }
    clearTimeout(this.retry);
    if (!outcome.again) {
      if (this.failing) this.logger.log("the renderer's cores were set after docker answered again");
      this.failing = false;
      return;
    }
    const nextTry = nextTryAt(this.clock.now(), this.everyMs);
    if (outcome.reason !== undefined && !this.failing) {
      this.logger.warn(`the renderer's cores were not set: ${outcome.reason}; next try at ${nextTry}`);
    }
    this.failing = this.failing || outcome.reason !== undefined;
    if (!this.closing) this.armRetry(held, cpus, attempt.turn, Date.parse(nextTry) - this.clock.now());
  }

  private armRetry(
    held: ReadonlySet<number>,
    cpus: () => Promise<number | undefined>,
    turn: number,
    delayMs: number,
  ): void {
    const attempt = { turn, retried: true, updated: false };
    this.retry = setTimeout(() => {
      this.work.run(() => this.write(held, cpus, attempt)).catch((error) => this.refused(error));
    }, delayMs);
    this.retry.unref();
  }

  /** Writes the wanted cores. */
  private async apply(
    host: string,
    held: ReadonlySet<number>,
    cpus: () => Promise<number | undefined>,
    attempt: Attempt,
  ): Promise<Outcome> {
    const count = held.size > 0 ? 0 : await cpus();
    if (count === undefined) return { again: true, reason: "docker's cores are not known" };
    const cores = held.size > 0 ? [...held] : Array.from({ length: count }, (_, core) => core);
    if (cores.length === 0) return DONE;
    const containers = await networkContainers(this.docker(), RENDER_NETWORK);
    if (attempt.retried && attempt.turn !== this.turn) return DONE;
    if (!containers) return this.withoutNetwork(attempt);
    const id = findRenderer(containers, host)?.id;
    if (id) {
      attempt.updated = true;
      await this.docker()(['update', '--cpuset-cpus', coreListText({ cores }), id]);
    }
    return DONE;
  }

  /**
   * No render network: a server outside compose has no renderer to set, or docker does not answer. A check's own try
   * does not ask, so it makes no extra docker call; the retry asks `docker info` and is done when docker answers.
   */
  private async withoutNetwork(attempt: Attempt): Promise<Outcome> {
    if (!attempt.retried) return { again: true, reason: undefined };
    await this.docker()(['info']);
    return DONE;
  }

  /**
   * The name of the renderer container, the one `docker stats` lists, or undefined when no host is set or the server runs
   * outside compose. Never rejects.
   */
  async container(): Promise<string | undefined> {
    if (!this.host) return undefined;
    try {
      return (await this.renderer(this.host))?.name;
    } catch (error) {
      this.logger.warn(`the renderer was not found: ${errorText(error)}`);
      return undefined;
    }
  }

  private async renderer(host: string): Promise<{ id: string; name: string | undefined } | undefined> {
    // A server outside compose has no render network: there is no renderer to set.
    const containers = await networkContainers(this.docker(), RENDER_NETWORK);
    return containers && findRenderer(containers, host);
  }
}

function findRenderer(
  containers: NetworkContainers,
  host: string,
): { id: string; name: string | undefined } | undefined {
  const found = Object.entries(containers).find(
    ([, item]) => item.IPv4Address?.startsWith(`${host}/`) || item.Name === host,
  );
  return found ? { id: found[0], name: found[1].Name } : undefined;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
