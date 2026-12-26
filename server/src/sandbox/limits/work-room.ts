/** What a start needs of the machine: memory, and cores for an agent. */
export interface WorkNeed {
  memoryBytes: number;
  cpus: number;
}

/** What the door asks for: an agent, a setup or a check command. */
export type RoomKind = 'agent' | 'setup' | 'check';

/** The kinds of container that run: the ones the door asks for, a project's service and the renderer. */
export type WorkKind = RoomKind | 'service' | 'renderer';

/** Docker's memory less the reserve, and Docker's CPUs. */
export interface RoomSize {
  totalBytes: number;
  cpus: number;
}

/** A running container with its last sample, and the start it belongs to when it has one. */
export interface RunningContainer {
  kind: WorkKind;
  start?: string;
  need?: WorkNeed;
  rssBytes: number;
  cpuPercent: number;
}

/** The running containers, and a tell when a sample or an end changes them. */
export interface RoomWork {
  containers(): RunningContainer[];
  onChange(listener: (event: 'sample' | 'end') => void): () => void;
}

export type RoomAnswer = { fits: true } | { fits: false; text: string };

interface RoomView {
  totalBytes: number;
  freeBytes: number;
  cpus: number;
}

interface Admitted {
  need: WorkNeed;
  kind: RoomKind;
}

const GB = 1024 ** 3;

function memoryText(need: WorkNeed, freeBytes: number): string {
  return `waiting for memory: needs ${(need.memoryBytes / GB).toFixed(1)} GB, ${(freeBytes / GB).toFixed(1)} GB free`;
}

function cpuText(need: WorkNeed, free: number): string {
  return `waiting for CPU: needs ${need.cpus.toFixed(1)} CPUs, ${free.toFixed(1)} free`;
}

/**
 * The one door for the memory and the cores of sandbox containers. A start fits when its need fits in Docker's memory
 * less the reserve, less what each running start counts (the larger of its need and the last samples of its containers)
 * and less what older refused starts still lack. An agent also fits only while the cores of the agents stay within
 * Docker's CPUs. A need larger than the whole room runs alone. While Docker's machine is unknown, everything fits.
 * It sends no query.
 */
export class WorkRoom {
  private size: () => RoomSize | undefined = () => undefined;
  private readonly admitted = new Map<string, Admitted>();
  /** The refused starts in the order of their first refusal, each with what it lacks and its place in its line. */
  private readonly kept = new Map<string, { need: WorkNeed; order: number }>();
  private readonly listeners = new Set<() => void>();
  private usedAtRefusal = 0;
  private arrivals = 0;

  constructor(private readonly work: RoomWork) {
    work.onChange((event) => this.changed(event));
  }

  /** Where the room reads Docker's machine: undefined until Docker has answered. */
  useSize(size: () => RoomSize | undefined): void {
    this.size = size;
  }

  /** The next place in the line of the starts: one sequence for every line that asks the room, so a start's order follows its arrival. */
  arrival(): number {
    return (this.arrivals += 1);
  }

  has(start: string): boolean {
    return this.admitted.has(start);
  }

  /**
   * Answers whether a start fits now. A start that fits is admitted, so its caller later calls `leave`.
   * `order` is the start's place in its line, smaller for an older start: a refused start keeps what it lacks only from
   * the starts after it in that line, however late each was refused. Without it, the order of the first refusal holds.
   */
  ask(start: string, need: WorkNeed, kind: RoomKind, order = Infinity): RoomAnswer {
    const size = this.size();
    if (!size || this.admitted.has(start)) {
      this.enter(start, need, kind);
      return { fits: true };
    }
    const text = this.refusal(start, need, kind, size, order);
    if (text === undefined) {
      this.enter(start, need, kind);
      this.kept.delete(start);
      return { fits: true };
    }
    if (!this.kept.has(start)) {
      this.kept.set(start, { need, order });
    }
    this.usedAtRefusal = this.used();
    return { fits: false, text };
  }

  /** Admits a start without asking, as a planner's call: it never waits and its memory counts. */
  enter(start: string, need: WorkNeed, kind: RoomKind): void {
    if (!this.admitted.has(start)) {
      this.admitted.set(start, { need, kind });
    }
  }

  /** A start ended: its room is free. Tells the listeners when it held any. */
  leave(start: string): void {
    const held = this.admitted.delete(start);
    const refused = this.kept.delete(start);
    if (held || refused) {
      this.wake();
    }
  }

  /** A start left its line before it started. */
  forget(start: string): void {
    this.leave(start);
  }

  onFree(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The room now, undefined while Docker's machine is unknown. */
  view(): RoomView | undefined {
    const size = this.size();
    return size
      ? { totalBytes: size.totalBytes, freeBytes: Math.max(0, size.totalBytes - this.used()), cpus: size.cpus }
      : undefined;
  }

  /** Why a start does not fit, or undefined when it does. */
  private refusal(start: string, need: WorkNeed, kind: RoomKind, size: RoomSize, order: number): string | undefined {
    const older = this.olderKept(start, order);
    if (this.admitted.size === 0 && older.length === 0) {
      // Alone: a need larger than the room, or a room a container of no start fills, still starts, so nothing waits for ever.
      return undefined;
    }
    const free = Math.max(0, size.totalBytes - this.used() - older.reduce((sum, kept) => sum + kept.memoryBytes, 0));
    const freeCpus = Math.max(0, size.cpus - this.agentCpus());
    if (need.memoryBytes > free) {
      return memoryText(need, free);
    }
    return kind === 'agent' && need.cpus > freeCpus ? cpuText(need, freeCpus) : undefined;
  }

  /** The refused starts before this one in its line; on a tie, the ones refused before it (all of them when it was not refused yet). */
  private olderKept(start: string, order: number): WorkNeed[] {
    const older: WorkNeed[] = [];
    let passed = false;
    for (const [key, kept] of this.kept) {
      if (key === start) {
        passed = true;
      } else if (kept.order < order || (kept.order === order && !passed)) {
        older.push(kept.need);
      }
    }
    return older;
  }

  private agentCpus(): number {
    let cpus = 0;
    for (const { need, kind } of this.admitted.values()) {
      cpus += kind === 'agent' ? need.cpus : 0;
    }
    return cpus;
  }

  /** Each admitted start counts the larger of its need and its containers' samples; any other container counts the larger of its link need and its sample. */
  private used(): number {
    const sampled = new Map<string, number>();
    let used = 0;
    for (const container of this.work.containers()) {
      if (container.start !== undefined && this.admitted.has(container.start)) {
        sampled.set(container.start, (sampled.get(container.start) ?? 0) + container.rssBytes);
      } else {
        used += Math.max(container.need?.memoryBytes ?? 0, container.rssBytes);
      }
    }
    for (const [start, { need }] of this.admitted) {
      used += Math.max(need.memoryBytes, sampled.get(start) ?? 0);
    }
    return used;
  }

  /** An end wakes the starts that wait; a sample wakes them only when it lowered what is used below its value at the last refusal. */
  private changed(event: 'sample' | 'end'): void {
    if (this.kept.size === 0) {
      return;
    }
    if (event === 'end') {
      this.wake();
      return;
    }
    if (this.used() < this.usedAtRefusal) {
      this.wake();
    }
  }

  private wake(): void {
    for (const listener of [...this.listeners]) {
      listener();
    }
  }
}
