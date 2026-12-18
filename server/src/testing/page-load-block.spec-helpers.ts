import { monitorEventLoopDelay } from 'perf_hooks';
import type { DataSource } from 'typeorm';
import { ServerStallEntity } from '../history/waits/server-stall.entities';

/** How long the main thread was blocked over a period, in real milliseconds, and how many stalls the server wrote down. */
export interface BlockFigures {
  /** The longest gap of the main loop above its sampling interval. */
  longestMs: number;
  /** The sum of every sampled gap above the sampling interval. */
  totalMs: number;
  /** The rows of server_stalls the period wrote. */
  stalls: number;
}

const RESOLUTION_MS = 1;
const NANOSECONDS = 1e6;

/**
 * Watches the main loop with perf_hooks, which no fake timer touches, so the figures are real milliseconds of the
 * statements and work that held the main thread.
 */
export class BlockMeter {
  private readonly histogram: ReturnType<typeof monitorEventLoopDelay> = monitorEventLoopDelay({
    resolution: RESOLUTION_MS,
  });
  private stalledBefore = 0;

  constructor(private readonly dataSource: DataSource) {}

  async start(): Promise<void> {
    this.stalledBefore = await this.dataSource.getRepository(ServerStallEntity).count();
    this.histogram.enable();
  }

  async stop(): Promise<BlockFigures> {
    this.histogram.disable();
    const stalls = (await this.dataSource.getRepository(ServerStallEntity).count()) - this.stalledBefore;
    const { max, mean, count } = this.histogram;
    return {
      longestMs: Math.max(0, max / NANOSECONDS - RESOLUTION_MS),
      totalMs: Math.max(0, (mean / NANOSECONDS - RESOLUTION_MS) * count),
      stalls,
    };
  }
}
