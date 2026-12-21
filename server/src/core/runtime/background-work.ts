/** A piece of background work that the register counts until it settles or is dropped, with the owner that tracks it. */
interface Entry {
  readonly owner: WorkOwner;
  /** Resolves when the work settles or the register drops it. It never rejects. */
  readonly gone: Promise<void>;
  /** Ends the entry's waits. */
  readonly release: () => void;
}

type Matches = (entry: Entry) => boolean;

/**
 * The register of the background work of the process: work that outlives the call that started it, such as a
 * chained write, a queued item, a pass or the work a timer starts. It holds no timer and no clock: an owner tracks
 * each promise, and a wait ends once nothing is left, work queued meanwhile included.
 */
class BackgroundWork {
  private readonly entries = new Set<Entry>();

  /** A handle that tracks work under the owner's name, and waits for that work only. */
  owner(name: string): WorkOwner {
    return new WorkOwner(name, this);
  }

  /** Counts the promise as work until it settles. The register forgets a rejection; the caller still gets it. */
  track<T>(owner: WorkOwner, promise: Promise<T>): Promise<T> {
    let release: () => void = () => undefined;
    const gone = new Promise<void>((resolve) => (release = resolve));
    const entry: Entry = { owner, gone, release };
    this.entries.add(entry);
    const forget = (): void => {
      this.entries.delete(entry);
      release();
    };
    void promise.then(forget, forget);
    return promise;
  }

  /**
   * Drops the counted promises of the named owners, or of every owner when none is named, for a process that died with
   * work still running: the waits pending on them end, and a promise that settles later changes nothing. Returns the
   * owners that held work, as `left()` gives them.
   */
  abandon(owners?: readonly string[]): string[] {
    const matches: Matches = (entry) => owners === undefined || owners.includes(entry.owner.name);
    const names = this.namesWhere(matches);
    for (const entry of this.entriesWhere(matches)) {
      entry.release();
      this.entries.delete(entry);
    }
    return names;
  }

  /**
   * Resolves when no work is left. With `giveUp`, it rejects with the owners left once `giveUp` resolves while work
   * is still left.
   */
  settled(giveUp?: Promise<void>): Promise<void> {
    return this.settle(() => true, giveUp);
  }

  /** The names of the owners that hold work, each once, in the order their work was tracked. */
  left(): string[] {
    return this.namesWhere(() => true);
  }

  /** Waits until no entry matches, and checks again after each round so that work queued meanwhile is waited for. */
  settle(matches: Matches, giveUp?: Promise<void>): Promise<void> {
    const drained = this.drain(matches);
    if (!giveUp) return drained;
    const gaveUp = giveUp.then(() => {
      const left = this.namesWhere(matches);
      if (left.length > 0) throw new Error(`still running: ${left.join(', ')}`);
    });
    return Promise.race([drained, gaveUp]);
  }

  private async drain(matches: Matches): Promise<void> {
    let pending = this.entriesWhere(matches);
    while (pending.length > 0) {
      await Promise.all(pending.map((entry) => entry.gone));
      pending = this.entriesWhere(matches);
    }
  }

  private entriesWhere(matches: Matches): Entry[] {
    return [...this.entries].filter(matches);
  }

  private namesWhere(matches: Matches): string[] {
    return [...new Set(this.entriesWhere(matches).map((entry) => entry.owner.name))];
  }
}

/** One owner's handle on the register: the work it tracks is the owner's, and its wait is for that work only. */
export class WorkOwner {
  constructor(
    readonly name: string,
    private readonly register: BackgroundWork,
  ) {}

  /** Counts the promise as this owner's work from now until it settles, and returns it. */
  track<T>(promise: Promise<T>): Promise<T> {
    return this.register.track(this, promise);
  }

  /** Resolves when this owner holds no work, work it queues meanwhile included. */
  settled(): Promise<void> {
    return this.register.settle((entry) => entry.owner === this);
  }
}

/** The register of the process: every owner tracks its background work here. */
export const backgroundWork = new BackgroundWork();
