import { takeCores } from '../../sandbox/limits/core-slices';

/** One checks step's turn in the line. CheckSlots sets `rank` when the first command of the turn gets a place. */
export class LineTurn {
  rank: number | undefined;
}

interface Waiting {
  key: string;
  /** The cores the command takes. */
  count: number;
  turn: LineTurn;
  arrival: number;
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

/** A turn that holds a place before one that holds none, turns that hold one by when they got it, and the rest by arrival. */
function inLineOrder(a: Waiting, b: Waiting): number {
  const [first, second] = [a.turn.rank, b.turn.rank];
  if (first === undefined && second !== undefined) return 1;
  if (first !== undefined && second === undefined) return -1;
  if (first !== undefined && second !== undefined && first !== second) return first - second;
  return a.arrival - b.arrival;
}

/**
 * One line of places for the check commands of the whole server. A place is the cores a command takes among Docker's
 * cores, and at most `limit()` places are held. The line is ordered by the turn of a command's checks
 * step, in the order the steps took their first place, and then by arrival, so a step's later commands keep its place.
 * The places are numbered from 0, and a number that is given back is given again.
 */
export class CheckSlots {
  /** The cores each held place holds, null when Docker's cores are unknown. */
  private readonly held = new Map<number, number[] | null>();
  private line: Waiting[] = [];
  private arrivals = 0;
  private ranks = 0;

  constructor(
    private readonly limit: () => number,
    private readonly cpus: () => number | undefined,
    private readonly halted: (key: string) => boolean = () => false,
  ) {}

  /**
   * Waits for a place of `count` cores (all of Docker's when it has fewer). `turn` is the checks step the command belongs to; a command without one is a turn of its own.
   * `onAhead` gets the number of commands before this one in the line, each time it changes.
   * Resolves with the place and the function that gives it back, or with null when the run is halted or `drop` took the command out of the line.
   */
  take(
    key: string,
    count: number,
    onAhead: (ahead: number) => void,
    turn = new LineTurn(),
  ): Promise<TakenPlace | null> {
    if (this.halted(key)) {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      this.line.push({ key, count, turn, arrival: (this.arrivals += 1), onAhead, resolve, told: -1 });
      this.line.sort(inLineOrder);
      this.advance();
    });
  }

  /** Takes every waiting command of a run out of the line. Places already given stay with their commands. */
  drop(key: string): void {
    const dropped = this.line.filter((waiting) => waiting.key === key);
    this.line = this.line.filter((waiting) => waiting.key !== key);
    for (const waiting of dropped) {
      waiting.resolve(null);
    }
    this.tell();
  }

  private advance(): void {
    for (let next = this.line[0]; next && this.held.size < this.limit(); next = this.line[0]) {
      const cores = this.coresFor(next.count);
      if (cores === undefined) {
        break;
      }
      this.line.shift();
      if (next.turn.rank === undefined) {
        next.turn.rank = this.ranks += 1;
        this.line.sort(inLineOrder);
      }
      const place = this.lowestFree();
      this.held.set(place, cores);
      next.resolve({ place, cores, release: this.releaser(place) });
    }
    this.tell();
  }

  /** The cores for a command of `count` cores: null when Docker's cores are unknown, undefined while too few are free. */
  private coresFor(count: number): number[] | null | undefined {
    const cpus = this.cpus();
    if (cpus === undefined) {
      return null;
    }
    return takeCores(cpus, new Set([...this.held.values()].flatMap((cores) => cores ?? [])), count);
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
