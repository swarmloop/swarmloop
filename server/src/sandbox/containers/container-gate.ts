import { randomUUID } from 'node:crypto';
import { Injectable, Optional } from '@nestjs/common';
import { AppConfig } from '../../config/env/env';
import { agentPlaceText } from '../../contract/views/agent/place';
import { STOP_NOTE, REASON } from '../../contract/states/run-state';
import type { StateReason } from '../../contract/states/run-state';
import { SERVER_PAUSE_NOTE } from '../../contract/states/server-pause';
import { WorkRoom } from '../limits/work-room';
import type { RoomAnswer, WorkNeed } from '../limits/work-room';

type Listener = (paused: boolean) => void;

const NO_NEED: WorkNeed = { memoryBytes: 0, cpus: 0 };
const FITS: RoomAnswer = { fits: true };

interface Held {
  key: string;
  /** The run shows this wait: the start is an agent's or a setup's, and a check held by the pause is not. */
  shown: boolean;
  go: () => void;
  drop: (error: ContainerDropped) => void;
}

/** An agent container waits for a place: `onWait` is told, once, how many places are busy. */
export interface AgentHold {
  /** The step the agent is for, as its chip names it. */
  step: string;
  onWait: (text: string) => void;
  /** The start takes no agent place: only the pause holds it. */
  withoutPlace?: boolean;
  /** What the start needs of the machine. Without it the start needs nothing and its containers' samples count. */
  need?: WorkNeed;
  /** The id of the start. A start that joins one the room already holds gives its id, and is not counted twice. */
  start?: string;
}

/** A setup container waits in the same line as the agents, and takes no agent place. */
export interface SetupHold {
  work: 'setup';
  onWait?: (text: string) => void;
  need?: WorkNeed;
  start?: string;
}

/** An agent or a setup that waits in the line for the room, and for an agent place while one is set. */
interface LineEntry {
  key: string;
  kind: 'agent' | 'setup';
  /** The step of an agent. */
  step?: string;
  need: WorkNeed;
  start: string;
  /** The room did not hold the start when it came, so this entry gives it back. */
  owned: boolean;
  /** The place in the line, smaller for an older entry: the room keeps what an entry lacks only from the ones after it. */
  order: number;
  onPaused: () => void;
  go: () => void;
  drop: (error: ContainerDropped) => void;
}

/** A Stop took a container out of the line before it started. The step ends blocked, not failed. */
export class ContainerDropped extends Error {
  constructor() {
    super(STOP_NOTE);
  }
}

/** The hold of a spawn's `held`: an agent's, a setup's, or none for a check (its own line asks the room) and an unheld start. */
export function lineHold(held: {
  agent?: AgentHold;
  work?: 'check' | 'setup';
  need?: WorkNeed;
  onWait?: (text: string) => void;
  start?: string;
}): AgentHold | SetupHold | undefined {
  if (held.agent) {
    return { ...held.agent, need: held.agent.need ?? held.need, start: held.start ?? held.agent.start };
  }
  return held.work === 'setup' ? { work: 'setup', onWait: held.onWait, need: held.need, start: held.start } : undefined;
}

/**
 * The one place that decides whether a held container may start, and the count of those that run. It holds starts
 * while the server is paused. Agents and setups wait in one line, in the order they came: the head starts when the
 * room fits it, and an agent also while AGENTS_PARALLEL, when it is set, has a place. An agent start marked
 * `withoutPlace` waits only for the pause, never for the line; its need counts in the room.
 */
@Injectable()
export class ContainerGate {
  private isPaused = false;
  private open = 0;
  private waiting: Held[] = [];
  private line: LineEntry[] = [];
  private agents = 0;
  private arrivals = 0;
  /** What the room told the line's head, while it refuses it. */
  private roomText: string | undefined;
  /** A place was given back since the listeners were told. */
  private placesChanged = false;
  private readonly agentsOfRun = new Map<string, number>();
  private readonly listeners = new Set<Listener>();
  private readonly placeListeners = new Set<() => void>();

  constructor(
    @Optional() private readonly config?: AppConfig,
    @Optional() private readonly room?: WorkRoom,
  ) {
    room?.onFree(() => this.wake());
  }

  paused(): boolean {
    return this.isPaused;
  }

  running(): number {
    return this.open;
  }

  /** What the agents of a run are doing in the line: the steps that wait, its agent containers that run, and the words. */
  agentWait(key: string): { steps: string[]; running: number; text: string } {
    return {
      steps: this.line.filter((entry) => entry.key === key && entry.kind === 'agent').map((entry) => entry.step ?? ''),
      running: this.agentsOfRun.get(key) ?? 0,
      text: this.waitText(this.line.find((entry) => entry.key === key)),
    };
  }

  /**
   * What the agent and setup starts of a run wait for now, in one rule: nothing while one of its agents runs; the
   * server's pause while the server is paused and a start of the run is held; the room or a free agent place while one
   * waits in the line.
   */
  startWait(key: string): StateReason | null {
    if ((this.agentsOfRun.get(key) ?? 0) > 0) {
      return null;
    }
    const first = this.line.find((entry) => entry.key === key);
    if (this.isPaused && (first || this.waiting.some((held) => held.key === key && held.shown))) {
      return { code: REASON.serverPause, message: SERVER_PAUSE_NOTE };
    }
    return first ? { code: REASON.agentPlace, message: this.waitText(first) } : null;
  }

  /** An agent that already waits for a place is told of the pause too: no place is handed out until it ends. */
  pause(): void {
    if (this.flip(true)) {
      for (const entry of this.line) {
        entry.onPaused();
      }
    }
  }

  /** Lets the held starts through in the order they came. */
  resume(): void {
    if (!this.flip(false)) {
      return;
    }
    const release = this.waiting;
    this.waiting = [];
    for (const held of release) {
      held.go();
    }
    this.startLine();
  }

  /** Takes every container of a run out of the wait. It rejects them; the ones already admitted stay. */
  drop(key: string): void {
    const dropped = this.waiting.filter((held) => held.key === key);
    this.waiting = this.waiting.filter((held) => held.key !== key);
    const gone = this.line.filter((entry) => entry.key === key);
    this.line = this.line.filter((entry) => entry.key !== key);
    for (const entry of gone) {
      if (entry.owned) {
        this.room?.forget(entry.start);
      }
    }
    for (const held of [...dropped, ...gone]) {
      held.drop(new ContainerDropped());
    }
  }

  /**
   * Resolves at once when not paused. When paused it says so once and resolves after the pause ends.
   * An agent or a setup (`hold` given) then waits in the line until the room fits it, and an agent also while
   * AGENTS_PARALLEL agent containers run, and says so once; an agent with `withoutPlace` does not wait for the line.
   * `key` is the run the container is for, so a Stop can take it out of the wait. The container counts from here until the returned release is called, which is safe to call twice.
   */
  async admit(onPaused: () => void, key: string, hold?: AgentHold | SetupHold): Promise<() => void> {
    if (this.isPaused) {
      onPaused();
      await new Promise<void>((go, drop) => this.waiting.push({ key, shown: hold !== undefined, go, drop }));
    }
    const giveBack = hold ? await this.place(key, hold, onPaused) : undefined;
    this.open += 1;
    let counted = true;
    return () => {
      if (counted) {
        counted = false;
        this.open -= 1;
        giveBack?.();
      }
    };
  }

  /** The runs that have an agent or a setup start held by the pause or waiting in the line. */
  waitingKeys(): string[] {
    const held = this.waiting.filter((entry) => entry.shown).map((entry) => entry.key);
    return [...new Set([...held, ...this.line.map((entry) => entry.key)])];
  }

  /** Told when a place was given back, or the head of the line got other words, so what each run waits for may have changed. */
  onPlaces(listener: () => void): () => void {
    this.placeListeners.add(listener);
    return () => this.placeListeners.delete(listener);
  }

  onChange(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private limit(): number {
    return this.config?.env.AGENTS_PARALLEL ?? Infinity;
  }

  /** An agent is held by a set AGENTS_PARALLEL while every place is taken: it does not ask the room, and keeps no memory. */
  private heldByPlace(entry: LineEntry | undefined): boolean {
    return entry?.kind === 'agent' && this.agents >= this.limit();
  }

  private waitText(entry: LineEntry | undefined): string {
    return entry && !this.heldByPlace(entry) && this.roomText !== undefined
      ? this.roomText
      : agentPlaceText(this.agents, this.limit());
  }

  /** Waits for the start and returns what gives it back. */
  private async place(key: string, hold: AgentHold | SetupHold, onPaused: () => void): Promise<() => void> {
    const start = hold.start ?? randomUUID();
    const need = hold.need ?? NO_NEED;
    const owned = this.room !== undefined && !this.room.has(start);
    if ('work' in hold) {
      await this.takePlace({ key, kind: 'setup', need, start, owned, onPaused }, hold.onWait);
      return () => this.release({ key, start, owned, agent: false });
    }
    if (hold.withoutPlace) {
      if (owned) {
        this.room?.enter(start, need, 'agent');
      }
      return () => this.release({ key, start, owned, agent: false });
    }
    await this.takePlace({ key, kind: 'agent', step: hold.step, need, start, owned, onPaused }, hold.onWait);
    return () => this.release({ key, start, owned, agent: true });
  }

  private takePlace(
    entry: Omit<LineEntry, 'go' | 'drop' | 'order'>,
    onWait: ((text: string) => void) | undefined,
  ): Promise<void> {
    return new Promise<void>((go, drop) => {
      const queued = { ...entry, order: (this.arrivals += 1), go, drop };
      this.line.push(queued);
      this.startLine();
      if (this.line.includes(queued)) {
        onWait?.(this.waitText(queued));
      }
    });
  }

  private release(start: { key: string; start: string; owned: boolean; agent: boolean }): void {
    if (start.agent) {
      this.agents -= 1;
      const left = (this.agentsOfRun.get(start.key) ?? 1) - 1;
      if (left > 0) {
        this.agentsOfRun.set(start.key, left);
      } else {
        this.agentsOfRun.delete(start.key);
      }
      this.placesChanged = true;
    }
    if (start.owned) {
      this.room?.leave(start.start);
    }
    this.wake();
  }

  /** Looks at the line again, and tells the place listeners when a start began, the head's words changed or a place came back. */
  private wake(): void {
    const changed = this.startLine() || this.placesChanged;
    this.placesChanged = false;
    if (changed) {
      for (const listener of this.placeListeners) {
        listener();
      }
    }
  }

  /**
   * Starts the line in order, and never while the server is paused. An agent held by a set AGENTS_PARALLEL is passed
   * over; the first start the room refuses ends the walk and gives the line its words. True when a start began or the
   * words changed.
   */
  private startLine(): boolean {
    if (this.isPaused) {
      return false;
    }
    const before = this.roomText;
    let began = false;
    let refused: string | undefined;
    for (const entry of [...this.line]) {
      if (this.heldByPlace(entry)) {
        continue;
      }
      const answer = this.room?.ask(entry.start, entry.need, entry.kind, entry.order) ?? FITS;
      if (!answer.fits) {
        refused = answer.text;
        break;
      }
      this.line.splice(this.line.indexOf(entry), 1);
      this.enter(entry);
      entry.go();
      began = true;
    }
    this.roomText = refused;
    return began || refused !== before;
  }

  private enter(entry: LineEntry): void {
    if (entry.kind === 'agent') {
      this.agents += 1;
      this.agentsOfRun.set(entry.key, (this.agentsOfRun.get(entry.key) ?? 0) + 1);
    }
  }

  private flip(paused: boolean): boolean {
    if (this.isPaused === paused) {
      return false;
    }
    this.isPaused = paused;
    for (const listener of this.listeners) {
      listener(paused);
    }
    return true;
  }
}
