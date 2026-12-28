import { Injectable } from '@nestjs/common';
import { HaltedRuns } from '../../core/errors/halted-runs';
import { StepStopped } from './step-stopped';

/** A run's halt: the signal its waits hold, and the Stop that asked for it when one did. */
interface Halt {
  readonly controller: AbortController;
  stop: { by?: string } | null;
}

/** Runs the user asked to stop. A crash retry checks this before starting again. */
@Injectable()
export class RunStop extends HaltedRuns {
  private readonly halts = new Map<string, Halt>();
  private readonly listeners: ((key: string) => void)[] = [];

  signal(key: string): AbortSignal {
    return this.haltOfKey(key).controller.signal;
  }

  /** Aborts the run's signal with a StepStopped. `stop` is recorded only when a Stop asked, and no later halt removes it. */
  halt(key: string, stop?: { by?: string }): void {
    const halt = this.haltOfKey(key);
    if (stop) halt.stop = stop;
    halt.controller.abort(new StepStopped());
    this.listeners.forEach((listener) => listener(key));
  }

  onHalted(listener: (key: string) => void): void {
    this.listeners.push(listener);
  }

  /** Drops a halted run's entry. An entry never halted stays, so a wait that holds its signal still hears a later halt. */
  clear(key: string): void {
    if (this.halts.get(key)?.controller.signal.aborted) this.halts.delete(key);
  }

  halted(key: string): boolean {
    return this.halts.get(key)?.controller.signal.aborted === true;
  }

  haltOf(key: string): { stop: { by?: string } | null } | null {
    const halt = this.halts.get(key);
    return halt?.controller.signal.aborted ? { stop: halt.stop } : null;
  }

  private haltOfKey(key: string): Halt {
    let halt = this.halts.get(key);
    if (!halt) {
      halt = { controller: new AbortController(), stop: null };
      this.halts.set(key, halt);
    }
    return halt;
  }
}
