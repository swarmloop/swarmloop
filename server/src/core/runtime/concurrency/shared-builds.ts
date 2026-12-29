interface InFlight<T> {
  /** The generation of the key when the build started. */
  generation: number;
  promise: Promise<T>;
}

/**
 * Keeps one build in flight for each key, so readers that ask for the same key while it runs share its result.
 * Each build is tagged with the key's generation; `moved` raises the generation, and a build of an older
 * generation is never given to a later reader, who starts a new one. A finished or failed build is forgotten,
 * and a key with no build in flight keeps nothing. A failure reaches every reader of that build.
 */
export class SharedBuilds<T, K = string> {
  private readonly inFlight = new Map<K, InFlight<T>>();
  /** The generation of each key that has a build in flight. */
  private readonly generations = new Map<K, number>();

  /** The build in flight for the key when it is of the current generation; else the result of a new `build`. */
  share(key: K, build: () => Promise<T>): Promise<T> {
    const generation = this.generations.get(key) ?? 0;
    const held = this.inFlight.get(key);
    if (held && held.generation === generation) return held.promise;
    const entry: InFlight<T> = { generation, promise: build() };
    this.inFlight.set(key, entry);
    this.generations.set(key, generation);
    const forget = (): void => {
      if (this.inFlight.get(key) !== entry) return;
      this.inFlight.delete(key);
      this.generations.delete(key);
    };
    entry.promise.then(forget, forget);
    return entry.promise;
  }

  /** The key changed: a build that is running now is not given to a reader who comes after this. */
  moved(key: K): void {
    const generation = this.generations.get(key);
    if (generation !== undefined) this.generations.set(key, generation + 1);
  }
}
