import { randomUUID } from 'node:crypto';
import { takeCores } from '../../../sandbox/limits/core-slices';
import type { WorkNeed, WorkRoom } from '../../../sandbox/limits/work-room';

/** What a check line asks of the room: the door, the wake and the shared arrival numbers. */
export type CheckRoom = Pick<WorkRoom, 'ask' | 'leave' | 'forget' | 'onFree' | 'arrival'>;

/** What a command that waits for a free place shows. */
export function waitingText(ahead: number): string {
  return `waiting for a free check slot (${ahead} ahead)`;
}

const NO_NEED: WorkNeed = { memoryBytes: 0, cpus: 0 };

interface Waiting {
  key: string;
  /** The cores the command takes. */
  count: number;
  /** The createdAt of the command's run. */
  age: string;
  /** Whether the command's run fixes main: its commands go before every other run's. */
  fixesMain: boolean;
  arrival: number;
  /** The id of the command's start in the room: its own, or the one of its step that it joins. */
  start: string;
  /** Whether `start` is the step's, which the command joins: the room is not asked and the start stays when the command ends. */
  joined: boolean;
  /** What the command and its services need of the room's memory. */
  need: WorkNeed;
  /** False while the command waits for `ready`; it keeps its place in the line but cannot start. */
  ready: boolean;
  /** The words of the room while its memory refuses the command in the last look at the line. */
  roomText?: string;
  /** Whether the room refused the command and keeps what it lacks. */
  refused: boolean;
  onWait: (text: string) => void;
  resolve: (taken: TakenPlace | null) => void;
  told?: string;
}

/** A place given to a command: its number, the cores it holds (null when Docker's cores are unknown), the start it holds in the room and the function that gives it back. */
interface TakenPlace {
  place: number;
  cores: number[] | null;
  start: string;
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
 * A command that fits the places and cores also asks the room for the memory of its start, with its place in the line as
 * the order of its ask, so the room keeps what an older command lacks from the later ones, agents' too.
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
    private readonly room?: CheckRoom,
  ) {
    room?.onFree(() => this.advance());
  }

  /**
   * Waits for a place of `count` cores (all of Docker's when it has fewer). `order.age` is the createdAt of the command's run; `order.fixesMain` tells that the run fixes main, which goes before every other run.
   * A command with `order.ready` keeps its place in the line but starts only once that promise has settled.
   * `order.need` is what the command and its services need of the room's memory. `order.joins` is a start of its step that the command runs inside: it takes that start, asks the room nothing and leaves it in place.
   * `onWait` gets the words of what the command waits for, each time they change: the room's while its memory refuses
   * the command, else the number of commands before it in the line.
   * Resolves with the place and the function that gives it back, or with null when the run is halted or `drop` took the command out of the line.
   */
  take(
    key: string,
    count: number,
    onWait: (text: string) => void,
    order: { age: string; fixesMain?: boolean; ready?: Promise<unknown>; need?: WorkNeed; joins?: string },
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
        arrival: this.room?.arrival() ?? (this.arrivals += 1),
        start: order.joins ?? randomUUID(),
        joined: order.joins !== undefined,
        need: order.need ?? NO_NEED,
        ready: order.ready === undefined,
        refused: false,
        onWait,
        resolve,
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
      if (!waiting.joined) this.room?.forget(waiting.start);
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
      next.resolve({ place, cores, start: next.start, release: this.releaser(place, next) });
    }
    this.tell();
  }

  /**
   * The first waiting command, in line order, that is ready, fits in the places and cores the commands before it do not
   * keep, and that the room admits. A command the room refuses keeps its places and cores as one that lacks them does,
   * and the walk goes on, so a small command may start in what the room does not keep for it.
   * Only a command that fits the places and cores is asked, and one the line holds back keeps no memory in the room.
   */
  private startable(): Waiting | undefined {
    for (;;) {
      const { fit, blocked } = this.walk();
      if (!this.releaseBlocked(blocked)) {
        return fit.find((waiting) => this.admits(waiting));
      }
    }
  }

  /** Splits the line, in order, into the commands that fit the places and cores that the ones before them do not keep, and the ones that do not. */
  private walk(): { fit: Waiting[]; blocked: Waiting[] } {
    const cpus = this.cpus();
    const free: Spare = {
      places: this.limit() - this.held.size,
      cores: cpus === undefined ? Infinity : cpus - this.heldCores().size,
    };
    const credits = this.credits();
    const kept: Spare = { places: 0, cores: 0 };
    const fit: Waiting[] = [];
    const blocked: Waiting[] = [];
    for (const waiting of this.line) {
      waiting.roomText = undefined;
      const cores = cpus === undefined ? 0 : Math.min(waiting.count, cpus);
      const starts = waiting.ready && free.places - kept.places >= 1 && free.cores - kept.cores >= cores;
      (starts ? fit : blocked).push(waiting);
      this.keep(kept, credits.get(waiting.key), cores);
    }
    return { fit, blocked };
  }

  /**
   * Gives back to the room what a command that the line now holds back kept there since its refusal, so it does not
   * keep memory against the command that holds it back. Returns whether any was given back, which wakes the line.
   */
  private releaseBlocked(blocked: Waiting[]): boolean {
    const refused = blocked.filter((waiting) => waiting.refused);
    for (const waiting of refused) {
      waiting.refused = false;
      this.room?.forget(waiting.start);
    }
    return refused.length > 0;
  }

  /** Asks the room for the start of a command that fits the places and cores; a refusal leaves its words on the command. */
  private admits(waiting: Waiting): boolean {
    if (waiting.joined) return true;
    const answer = this.room?.ask(waiting.start, waiting.need, 'check', waiting.arrival);
    if (answer && !answer.fits) {
      waiting.roomText = answer.text;
      waiting.refused = true;
      return false;
    }
    return true;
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

  private releaser(place: number, { start, joined }: Waiting): () => void {
    let given = false;
    return () => {
      if (!given) {
        given = true;
        this.held.delete(place);
        if (!joined) this.room?.leave(start);
        this.advance();
      }
    };
  }

  private tell(): void {
    this.line.forEach((waiting, ahead) => {
      const text = waiting.roomText ?? waitingText(ahead);
      if (waiting.told !== text) {
        waiting.told = text;
        waiting.onWait(text);
      }
    });
  }
}
