/** A fixed list of ports, each held by one lease at a time. A caller that finds none held waits for a release, in order. */
export class PortPool {
  private readonly held = new Set<number>();
  private readonly waiting: ((port: number) => void)[] = [];

  constructor(private readonly ports: number[]) {}

  /** The lowest port nobody holds, or, once every port is held, the next one freed. */
  take(): Promise<number> {
    const port = this.lowestFree();
    if (port !== undefined) {
      this.held.add(port);
      return Promise.resolve(port);
    }
    return new Promise((resolve) => this.waiting.push(resolve));
  }

  /** Frees the port, and hands the lowest free port to the first caller that waits. */
  free(port: number): void {
    this.held.delete(port);
    const next = this.waiting.shift();
    if (next) {
      const lowest = this.lowestFree();
      if (lowest !== undefined) {
        this.held.add(lowest);
        next(lowest);
      }
    }
  }

  private lowestFree(): number | undefined {
    return this.ports.filter((port) => !this.held.has(port)).sort((a, b) => a - b)[0];
  }
}
