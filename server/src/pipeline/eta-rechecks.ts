import type { Clock } from '../core/clock';

/** The longest delay a timer takes; a later moment is armed for this long, and the one that fires works the estimate out again. */
const MAX_DELAY_MS = 2 ** 31 - 1;

/**
 * The moments a run's estimate changes by itself, one timer for each run key: the run's time in its step passing the
 * next longer sample. Arming a run again replaces its timer; closing stops all of them.
 */
export class EtaRechecks {
  private readonly timers = new Map<string, NodeJS.Timeout>();

  constructor(private readonly clock: Clock) {}

  /** Calls `fire` at the ISO moment `atIso`, in place of any timer the run has. */
  arm(key: string, atIso: string, fire: () => void): void {
    this.clear(key);
    const wait = Math.min(MAX_DELAY_MS, Math.max(0, Date.parse(atIso) - this.clock.now()));
    const timer = setTimeout(() => {
      this.timers.delete(key);
      fire();
    }, wait);
    timer.unref();
    this.timers.set(key, timer);
  }

  clear(key: string): void {
    clearTimeout(this.timers.get(key));
    this.timers.delete(key);
  }

  stop(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }
}
