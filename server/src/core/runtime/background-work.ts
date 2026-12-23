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
  private readonly processOwners: WorkOwner[] = [];

  /**
   * A handle that tracks work under the owner's name, and waits for that work only. `fedBy` names the owners whose
   * work feeds this one: its close waits for their work as well, so their late work on it is never refused.
   * `ownedByProcess` marks an owner whose work every app in the process shares, such as the lock over shared
   * worktrees, the fetches into shared checkouts or the refresh of a shared login: no app closes it, the process
   * does, through `closeProcessOwners`.
   */
  owner(name: string, options: { fedBy?: readonly string[]; ownedByProcess?: boolean } = {}): WorkOwner {
    const owner = new WorkOwner(name, this, options.fedBy ?? []);
    if (options.ownedByProcess) this.processOwners.push(owner);
    return owner;
  }

  /** Closes every owner of the process at once, each by its own close rule, when the process stops. */
  async closeProcessOwners(): Promise<void> {
    await Promise.all(this.processOwners.map((owner) => owner.close()));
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

  /** Whether any entry matches right now. */
  holds(matches: Matches): boolean {
    return this.entriesWhere(matches).length > 0;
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

/**
 * One owner's handle on the register: the work it tracks is the owner's, and its wait is for that work only. Work
 * started through `run` or `queue`, or handed to `track`, is refused once `close` has returned, so a closed owner
 * counts none of it.
 */
export class WorkOwner {
  private tail: Promise<unknown> = Promise.resolve();
  private closed = false;

  constructor(
    readonly name: string,
    private readonly register: BackgroundWork,
    private readonly fedBy: readonly string[] = [],
  ) {}

  /**
   * Counts the promise as this owner's work from now until it settles, and returns it. A closed owner counts none: it
   * returns the refusal, and the promise, already started, keeps running with its failure left to nobody.
   */
  track<T>(promise: Promise<T>): Promise<T> {
    if (this.closed) {
      void promise.catch(() => undefined);
      return this.refuse();
    }
    return this.register.track(this, promise);
  }

  /** Starts the work as this owner's, or rejects at once, running none of it, when the owner is closed. */
  run<T>(work: () => Promise<T>): Promise<T> {
    if (this.closed) return this.refuse();
    return this.track(work());
  }

  /**
   * Runs the work after the work queued before it on this owner. A failure does not stop the next work, and the
   * caller gets the failure, or the refusal of a closed owner.
   */
  queue<T>(work: () => Promise<T>): Promise<T> {
    if (this.closed) return this.refuse();
    const next = this.tail.then(work);
    this.tail = this.track(next.catch(() => undefined));
    return next;
  }

  /**
   * Resolves when this owner and the owners that feed it hold no work, work queued meanwhile included, and from then
   * on refuses new work. The mark is set in the tick that finds no work left, so work queued before that is run.
   */
  async close(): Promise<void> {
    const matches: Matches = (entry) => entry.owner === this || this.fedBy.includes(entry.owner.name);
    do {
      await this.register.settle(matches);
    } while (this.register.holds(matches));
    this.closed = true;
  }

  /** Resolves when this owner holds no work, work it queues meanwhile included. */
  settled(): Promise<void> {
    return this.register.settle((entry) => entry.owner === this);
  }

  private refuse(): Promise<never> {
    return Promise.reject(new Error(`${this.name} is closed`));
  }
}

/** The register of the process: every owner tracks its background work here. */
export const backgroundWork = new BackgroundWork();
