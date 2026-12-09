import type { Clock } from '../clock';

/** A live update or request that takes longer than this writes its slow line. */
export const SLOW_MS = 1000;

/** Runs the work, and adds its time to the named phase only when the caller keeps phase times. */
export function timed<T>(phases: PhaseTimes | undefined, name: string, work: () => Promise<T>): Promise<T> {
  return phases === undefined ? work() : phases.time(name, work);
}

/** The milliseconds each named phase of one piece of work took, for its slow line. */
export class PhaseTimes {
  private readonly started: number;
  private readonly phases = new Map<string, number>();

  constructor(private readonly clock: Clock) {
    this.started = clock.now();
  }

  /** Runs the work and adds the milliseconds it took to the phase, also when it throws. */
  async time<T>(name: string, work: () => Promise<T>): Promise<T> {
    const began = this.clock.now();
    try {
      return await work();
    } finally {
      this.add(name, this.clock.now() - began);
    }
  }

  add(name: string, ms: number): void {
    this.phases.set(name, (this.phases.get(name) ?? 0) + ms);
  }

  /** The milliseconds since this was built. */
  took(): number {
    return this.clock.now() - this.started;
  }

  line(): string {
    return [...this.phases].map(([name, ms]) => `${name} ${ms} ms`).join(', ');
  }
}
