/** The hold an interrupt that has left its step keeps on its run until it releases it. */
export interface Hold {
  stopped(): boolean;
  release(): void;
}

interface HoldEntry {
  stopped: boolean;
  done: Promise<void>;
  finish: () => void;
}

/** The one hold of each key: no start takes a held run, and a second interrupt of the key waits for its release. */
export class RunHolds {
  private readonly holds = new Map<string, HoldEntry>();

  held(key: string): boolean {
    return this.holds.has(key);
  }

  take(key: string): Hold {
    let finish: () => void = () => undefined;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const entry: HoldEntry = { stopped: false, done, finish };
    this.holds.set(key, entry);
    let released = false;
    return {
      stopped: () => entry.stopped,
      release: () => {
        if (released) return;
        released = true;
        if (this.holds.get(key) === entry) this.holds.delete(key);
        entry.finish();
      },
    };
  }

  /** Resolves when the key's hold is released, at once when nothing holds the key. */
  released(key: string): Promise<void> {
    return this.holds.get(key)?.done ?? Promise.resolve();
  }

  /** Marks the key's current hold as stopped by a Stop. */
  stop(key: string): void {
    const entry = this.holds.get(key);
    if (entry) entry.stopped = true;
  }
}
