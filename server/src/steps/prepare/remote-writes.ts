const keyOf = (login: string, host: string): string => `${login}\u0000${host}`;

/** The pending refreshes of the remote lists, and the order of the writes to each stored row; both live in memory. */
export class RemoteWrites {
  private readonly pending = new Set<string>();
  private readonly chains = new Map<string, Promise<void>>();

  mark(login: string, host: string): void {
    this.pending.add(keyOf(login, host));
  }

  clear(login: string, host: string): void {
    this.pending.delete(keyOf(login, host));
  }

  has(login: string, host: string): boolean {
    return this.pending.has(keyOf(login, host));
  }

  /** Runs the work after every earlier write to the same row ended; a write that failed does not stop the next. */
  serial<T>(login: string, host: string, work: () => Promise<T>): Promise<T> {
    const key = keyOf(login, host);
    const run = (this.chains.get(key) ?? Promise.resolve()).then(work);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.chains.set(key, tail);
    void tail.then(() => {
      if (this.chains.get(key) === tail) {
        this.chains.delete(key);
      }
    });
    return run;
  }
}
