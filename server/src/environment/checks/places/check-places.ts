import type { SampleDraft } from '../../../history/visits/visit';
import type { CpuSlice } from '../../../sandbox/launch/types';
import type { WorkNeed } from '../../../sandbox/limits/work-room';
import type { EnvironmentInput } from '../../project/types';
import { CheckCapacity } from './check-capacity';
import { CheckSlots, type CheckRoom } from './check-slots';

export interface CheckPlacesDeps {
  checksParallel: () => number;
  /** Reads the cores Docker has, so the cores a command takes are known before it takes a place. */
  readCores?: () => Promise<{ cpus: number } | undefined>;
  /** Keeps cores from the agents and setup that start while a browser check's browser uses them, and runs the renderer on them. Gives them back once. */
  holdCores?: (cores: number[]) => Promise<() => Promise<void>>;
  /** Samples the renderer into `samples` while a browser check holds cores for its browser. Returns the stop, which is called before the cores are given back. */
  sampleRenderer?: (samples: SampleDraft[], commandIndex: number) => Promise<() => void>;
  halted?: (key: string) => boolean;
  /** The room a command's start asks for memory. Without it only the places and cores bound the commands. */
  room?: CheckRoom;
}

/** The line of places of the check commands: their cores among Docker's CPUs, and the browser cores a browser check holds. */
export class CheckPlaces {
  private readonly slots: CheckSlots;
  private readonly capacity: CheckCapacity;

  constructor(private readonly deps: CheckPlacesDeps) {
    this.capacity = new CheckCapacity(deps.readCores);
    this.slots = new CheckSlots(deps.checksParallel, () => this.capacity.cpus(), deps.halted, deps.room);
  }

  /** Takes the waiting commands of a run out of the line, so they never start. */
  stopWaiting(key: string): void {
    this.slots.drop(key);
  }

  /**
   * Runs `fn` in a place of the line, with the cores its command takes as its own. A browser check's place also holds the
   * cores of its browser until `fn` ends, so no check takes them and no agent or setup that starts meanwhile gets them,
   * and the renderer's browser runs on them: the hold is made before `fn` starts and given back before the place is. The
   * renderer is sampled from the hold to its end, when the check command is known by `need.commandIndex`.
   * `need.memory` is what the command and its services need of the room: the place is one start in it, whose id `fn`
   * gets as the start its containers join. A command whose input holds a start already (`heldStart`) joins that start instead:
   * it asks the room nothing, so it never waits for memory its own step holds. `onWait` gets the words of what the command waits for.
   * Null when a Stop took the command out of the line.
   */
  async withPlace<T>(
    input: EnvironmentInput,
    need: { command: number; browser: number; commandIndex?: number; memory?: WorkNeed },
    onWait: (text: string) => void,
    fn: (place: number, cpuSlice: CpuSlice | null | undefined, start: string) => Promise<T>,
    ready?: Promise<unknown>,
  ): Promise<T | null> {
    try {
      if (this.deps.readCores) await this.capacity.enter();
      const taken = await this.slots.take(input.key, need.command + need.browser, onWait, {
        age: input.run.createdAt,
        fixesMain: Boolean(input.run.fixesMain),
        ready,
        need: need.memory,
        joins: input.heldStart,
      });
      if (!taken) return null;
      const own = taken.cores?.slice(0, need.command);
      const browserCores = taken.cores?.slice(need.command) ?? [];
      const releaseBrowser = browserCores.length > 0 ? await this.deps.holdCores?.(browserCores) : undefined;
      let stopSamples: (() => void) | undefined;
      try {
        if (releaseBrowser) stopSamples = await this.sampleRenderer(input, need.commandIndex);
        return await fn(taken.place, own ? { cores: own } : null, taken.start);
      } finally {
        stopSamples?.();
        if (releaseBrowser) await releaseBrowser();
        taken.release();
      }
    } finally {
      if (this.deps.readCores) this.capacity.leave();
    }
  }

  private async sampleRenderer(input: EnvironmentInput, commandIndex?: number): Promise<(() => void) | undefined> {
    if (commandIndex === undefined || !input.samples) return undefined;
    return this.deps.sampleRenderer?.(input.samples, commandIndex);
  }
}
