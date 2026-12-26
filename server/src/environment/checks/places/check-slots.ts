import { takeCores } from '../../../sandbox/limits/core-slices';

interface Waiting {
  key: string;
  /** The cores the command takes. */
  count: number;
  /** The createdAt of the command's run. */
  age: string;
  /** Whether the command's run fixes main: its commands go before every other run's. */
  fixesMain: boolean;
  arrival: number;
  /** False while the command waits for `ready`; it keeps its place in the line but cannot start. */
  ready: boolean;
  onAhead: (ahead: number) => void;
  resolve: (taken: TakenPlace | null) => void;
  told: number;
}

/** A place given to a command: its number, the cores it holds (null when Docker's cores are unknown) and the function that gives it back. */
interface TakenPlace {
  place: number;
  cores: number[] | null;
  release: () => void;
}

/** What a held place holds: the run it belongs to and its cores (null when Docker's cores are unknown). */
interface Held {
  key: string;
  cores: number[] | null;
}

/** What a run's held places will give back to its own waiting commands. */
interface Credit {
  places: number;
  cores: number;
}

/** What older waiting commands keep for themselves, and what is still free. */
interface Spare {
  places: number;
  cores: number;
}

/** A run that fixes main first, then the older run (its createdAt, then its key), and one run's commands by arrival. */
function inLineOrder(a: Waiting, b: Waiting): number {
  if (a.fixesMain !== b.fixesMain) return a.fixesMain ? -1 : 1;
  if (a.age !== b.age) return a.age < b.age ? -1 : 1;
  return a.key.localeCompare(b.key) || a.arrival - b.arrival;
}

/**
 * One line of places for the check commands of the whole server. A place is the cores a command takes among Docker's
 * cores, and at most `limit()` places are held. The line serves the commands of a run that fixes main first, then orders by the age of a command's run, the oldest first, then by the
 * run's key and then by arrival, so every checks step of a run keeps its place. A command that cannot start keeps the places and cores it
 * lacks, counting as its own those its run's running commands will give back, and a later command starts only on what is left.
 * The places are numbered from 0, and a number that is given back is given again.
 */
export class CheckSlots {
  /** The run and cores of each held place. */
  private readonly held = new Map<number, Held>();
  private line: Waiting[] = [];
  private arrivals = 0;

  constructor(
    private readonly limit: () => number,
    private readonly cpus: () => number | undefined,
    private readonly halted: (key: string) => boolean = () => false,
  ) {}

  /**
   * Waits for a place of `count` cores (all of Docker's when it has fewer). `order.age` is the createdAt of the command's run; `order.fixesMain` tells that the run fixes main, which goes before every other run.
   * A command with `order.ready` keeps its place in the line but starts only once that promise has settled.
   * `onAhead` gets the number of commands before this one in the line, each time it changes.
   * Resolves with the place and the function that gives it back, or with null when the run is halted or `drop` took the command out of the line.
   */
  take(
    key: string,
    count: number,
    onAhead: (ahead: number) => void,
    order: { age: string; fixesMain?: boolean; ready?: Promise<unknown> },
  ): Promise<TakenPlace | null> {
    if (this.halted(key)) {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      const waiting: Waiting = {
        key,
        count,
        age: order.age,
        fixesMain: order.fixesMain ?? false,
        arrival: (this.arrivals += 1),
        ready: order.ready === undefined,
        onAhead,
        resolve,
        told: -1,
      };
      this.line.push(waiting);
      this.line.sort(inLineOrder);
      const open = () => {
        waiting.ready = true;
        this.advance();
      };
      void order.ready?.then(open, open);
      this.advance();
    });
  }

  /** Takes every waiting command of a run out of the line, which frees what they kept. Places already given stay with their commands. */
  drop(key: string): void {
    const dropped = this.line.filter((waiting) => waiting.key === key);
    this.line = this.line.filter((waiting) => waiting.key !== key);
    for (const waiting of dropped) {
      waiting.resolve(null);
    }
    this.advance();
  }

  private advance(): void {
    for (let next = this.startable(); next; next = this.startable()) {
      this.line.splice(this.line.indexOf(next), 1);
      const cores = this.coresFor(next.count);
      const place = this.lowestFree();
      this.held.set(place, { key: next.key, cores });
      next.resolve({ place, cores, release: this.releaser(place) });
    }
    this.tell();
  }

  /** The first waiting command, in line order, that is ready and fits in what the commands before it do not keep. */
  private startable(): Waiting | undefined {
    const cpus = this.cpus();
    const free: Spare = {
      places: this.limit() - this.held.size,
      cores: cpus === undefined ? Infinity : cpus - this.heldCores().size,
    };
    const credits = this.credits();
    const kept: Spare = { places: 0, cores: 0 };
    for (const waiting of this.line) {
      const cores = cpus === undefined ? 0 : Math.min(waiting.count, cpus);
      if (waiting.ready && free.places - kept.places >= 1 && free.cores - kept.cores >= cores) {
        return waiting;
      }
      this.keep(kept, credits.get(waiting.key), cores);
    }
    return undefined;
  }

  /** Adds what a command that cannot start lacks to `kept`, using up the credit of its run first. */
  private keep(kept: Spare, credit: Credit | undefined, cores: number): void {
    const own = credit ? Math.min(cores, credit.cores) : 0;
    if (credit) credit.cores -= own;
    kept.cores += cores - own;
    if (credit && credit.places > 0) {
      credit.places -= 1;
    } else {
      kept.places += 1;
    }
  }

  /** For each run, the places and cores its held places will give back. */
  private credits(): Map<string, Credit> {
    const credits = new Map<string, Credit>();
    for (const { key, cores } of this.held.values()) {
      const credit = credits.get(key) ?? { places: 0, cores: 0 };
      credit.places += 1;
      credit.cores += cores?.length ?? 0;
      credits.set(key, credit);
    }
    return credits;
  }

  private heldCores(): Set<number> {
    return new Set([...this.held.values()].flatMap(({ cores }) => cores ?? []));
  }

  /** The cores for a command of `count` cores: null when Docker's cores are unknown. */
  private coresFor(count: number): number[] | null {
    const cpus = this.cpus();
    return cpus === undefined ? null : (takeCores(cpus, this.heldCores(), count) ?? null);
  }

  private lowestFree(): number {
    let place = 0;
    while (this.held.has(place)) {
      place += 1;
    }
    return place;
  }

  private releaser(place: number): () => void {
    let given = false;
    return () => {
      if (!given) {
        given = true;
        this.held.delete(place);
        this.advance();
      }
    };
  }

  private tell(): void {
    this.line.forEach((waiting, ahead) => {
      if (waiting.told !== ahead) {
        waiting.told = ahead;
        waiting.onAhead(ahead);
      }
    });
  }
}
