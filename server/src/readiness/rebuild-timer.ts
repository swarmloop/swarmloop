import { Logger } from '@nestjs/common';

/**
 * The timer that rebuilds a report while somebody watches it: it starts with the first watch, rebuilds every period,
 * and stops itself on the tick that finds no watch left.
 */
export class RebuildTimer {
  private readonly logger = new Logger(RebuildTimer.name);
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly periodMs: number,
    private readonly watching: () => boolean,
    private readonly rebuild: () => Promise<unknown>,
  ) {}

  start(): void {
    if (this.timer) {
      return;
    }
    this.timer = setInterval(() => this.tick(), this.periodMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private tick(): void {
    if (!this.watching()) {
      this.stop();
      return;
    }
    this.rebuild().catch((error) => this.logger.warn(`readiness rebuild failed: ${String(error)}`));
  }
}
