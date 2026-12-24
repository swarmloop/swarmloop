import { Injectable, Logger } from '@nestjs/common';
import { inOperation } from '../core/runtime/operation';
import type { BacklogChange, LiveChange, WatchChange } from './change';

/** The socket of a watcher: its id, the login it signed in with (null with sign-in off) and a way to send to it. */
export interface WatchSocket {
  id: string;
  login: string | null;
  emit: (event: string, payload: unknown) => void;
}

/** The part to send and the state the next call of the definition starts from. */
export interface WatchResult {
  part: unknown;
  state: unknown;
}

/** How one watched read is answered: its owner gives it with `define`. */
export interface WatchDefinition {
  /** The whole view for a new watch; null when this login has none, and the watch then sends nothing. */
  first: (query: unknown, login: string | null) => Promise<WatchResult | null>;
  /** What changed since the state, given the changes the watch heeds; null when nothing did. */
  next: (
    query: unknown,
    login: string | null,
    state: unknown,
    changes: readonly WatchChange[],
  ) => Promise<WatchResult | null>;
  /** True when a batch of changes can move the answer of the watch with this query. */
  heeds?: (changes: LiveChange[], backlogChanges: BacklogChange[], query: unknown) => boolean;
  /** The message a part is sent in; the query words and the part when absent. */
  payload?: (query: unknown, part: unknown) => unknown;
  /** True when the answer depends on the login: the read is then held for each login and not once for every socket. */
  perLogin?: boolean;
  /** The part that gives a socket joining a held read its whole view from the state; `{ view: state }` when absent. */
  whole?: (state: unknown) => unknown;
}

/** A socket that watches a held read. It gets parts once its whole view was sent. */
interface Member {
  socket: WatchSocket;
  sent: boolean;
}

/** One watched read, held once for every socket that watches it. */
interface Reading {
  /** The key it is held under in `reads`. */
  held: string;
  name: string;
  query: unknown;
  /** The login the definition is called with: the one of the socket that started the read. */
  login: string | null;
  kept: unknown;
  /** True once a first answer was kept. */
  ready: boolean;
  /** True while a call of the definition runs: a socket that joins then is served by that call or after it, never by another read. */
  running: boolean;
  gone: boolean;
  /** The calls of this read run one after another, so its parts keep their order. */
  tail: Promise<unknown>;
  /** The call that has not started yet. A call asked for before it starts reads the answer as of its own start, so it is this one. */
  queued: Promise<boolean> | null;
  /** The changes the queued call will hand to the definition. */
  pending: WatchChange[];
  members: Map<string, Member>;
}

/** The names whose watches are held for each query; every other name holds one watch for each socket. */
const PER_QUERY = new Set(['runs', 'step']);

/** What a socket's watch is kept under: its name, and its query for `runs` and `step`. */
function watchKey(name: string, query: unknown): string {
  return PER_QUERY.has(name) ? `${name}\u0000${JSON.stringify(query)}` : name;
}

/** What a read is held under: its name and query, and the login when the answer depends on it. */
function heldKey(name: string, query: unknown, login: string | null, perLogin: boolean): string {
  return `${name}\u0000${JSON.stringify(query)}${perLogin ? `\u0000${JSON.stringify(login)}` : ''}`;
}

/** The one registry of watched reads: what each socket watches, the state of each read, and the parts sent to its sockets. */
@Injectable()
export class LiveWatches {
  private readonly logger = new Logger(LiveWatches.name);
  private readonly definitions = new Map<string, WatchDefinition>();
  private readonly sockets = new Map<string, WatchSocket>();
  /** The read each socket watches, by the key of its watch. */
  private readonly watches = new Map<string, Map<string, Reading>>();
  private readonly reads = new Map<string, Reading>();

  connect(socket: WatchSocket): void {
    this.sockets.set(socket.id, socket);
  }

  /** Ends the watches of a socket by name (every query of `runs` and `step`), or all of them and the socket itself when no name is given. */
  forget(socketId: string, name?: string): void {
    const watches = this.watches.get(socketId);
    for (const [key, reading] of watches ?? []) {
      if (name === undefined || reading.name === name) {
        this.leave(reading, socketId);
        watches?.delete(key);
      }
    }
    if (name === undefined) {
      this.watches.delete(socketId);
      this.sockets.delete(socketId);
    }
  }

  define(name: string, definition: WatchDefinition): void {
    this.definitions.set(name, definition);
  }

  /** The names of the defined watches, in the order they were defined. */
  names(): string[] {
    return [...this.definitions.keys()];
  }

  /**
   * Starts a watch, replacing the socket's watch of the same name (and query for `runs` and `step`), and sends the whole
   * view: from the held state when the read is already held, else from the read's first answer. Resolves true when a
   * part was sent to the socket under this watch, false when none was.
   */
  watch(socketId: string, name: string, query: unknown): Promise<boolean> {
    const socket = this.sockets.get(socketId);
    const definition = this.definitions.get(name);
    if (!socket || !definition) {
      return Promise.resolve(false);
    }
    const watches = this.watches.get(socketId) ?? new Map<string, Reading>();
    this.watches.set(socketId, watches);
    const key = watchKey(name, query);
    const reading = this.readOf(name, query, socket.login, definition);
    const replaced = watches.get(key);
    const member: Member = { socket, sent: false };
    reading.members.set(socketId, member);
    watches.set(key, reading);
    if (replaced && replaced !== reading) {
      this.leave(replaced, socketId);
    }
    const sent = reading.ready || reading.running ? this.join(reading, member) : this.step(reading);
    return sent.then(() => reading.members.get(socketId) === member && member.sent);
  }

  /** Works out the answer of each matching read of the name again and sends only the parts that changed. */
  async refresh(
    name: string,
    match?: (query: unknown) => boolean,
    changes: readonly WatchChange[] = [],
  ): Promise<void> {
    const due = [...this.reads.values()].filter((reading) => reading.name === name && (match?.(reading.query) ?? true));
    await Promise.all(due.map((reading) => this.step(reading, changes)));
  }

  /** Refreshes the reads whose definition heeds the batch, handing each the changes it heeds. */
  async onBatch(changes: LiveChange[], backlogChanges: BacklogChange[]): Promise<void> {
    const due = [...this.reads.values()].flatMap((reading) => {
      const heeds = this.definitions.get(reading.name)?.heeds;
      if (!heeds?.(changes, backlogChanges, reading.query)) {
        return [];
      }
      const heeded: WatchChange[] = [
        ...changes.filter((change) => heeds([change], [], reading.query)),
        ...backlogChanges
          .filter((change) => heeds([], [change], reading.query))
          .map(({ backlog }): WatchChange => ({ kind: 'backlog', backlog })),
      ];
      return [{ reading, heeded }];
    });
    await Promise.all(due.map(({ reading, heeded }) => this.step(reading, heeded)));
  }

  watching(name: string): boolean {
    return [...this.reads.values()].some((reading) => reading.name === name);
  }

  /** Sends to the sockets of one login. */
  toPerson(login: string | null, event: string, payload: unknown): void {
    for (const socket of this.sockets.values()) {
      if (socket.login === login) {
        socket.emit(event, payload);
      }
    }
  }

  /** The held read of the name and query (and login), made when none is held. */
  private readOf(name: string, query: unknown, login: string | null, definition: WatchDefinition): Reading {
    const held = heldKey(name, query, login, definition.perLogin === true);
    const found = this.reads.get(held);
    if (found) {
      return found;
    }
    const reading: Reading = {
      held,
      name,
      query,
      login,
      kept: undefined,
      ready: false,
      running: false,
      gone: false,
      tail: Promise.resolve(),
      queued: null,
      pending: [],
      members: new Map(),
    };
    this.reads.set(held, reading);
    return reading;
  }

  /** The socket stops watching the read; a read with no socket left is dropped. */
  private leave(reading: Reading, socketId: string): void {
    reading.members.delete(socketId);
    if (reading.members.size === 0) {
      reading.gone = true;
      if (this.reads.get(reading.held) === reading) {
        this.reads.delete(reading.held);
      }
    }
  }

  /**
   * One call of a read's definition after the calls before it: the whole view until one was kept, then what changed.
   * A call asked for while another waits to start is that one, so a slow read never leaves a queue behind it, and it
   * hands the definition the changes of every ask it served.
   */
  private step(reading: Reading, changes: readonly WatchChange[] = []): Promise<boolean> {
    reading.pending.push(...changes);
    if (reading.queued) {
      return reading.queued;
    }
    const call = reading.tail.then(() => {
      reading.queued = null;
      const heeded = reading.pending;
      reading.pending = [];
      return this.send(reading, heeded);
    });
    reading.queued = call;
    reading.tail = call;
    return call;
  }

  /** Gives a socket that joins a ready read, or one whose first call runs, the held view whole after the calls before it, with no read. */
  private join(reading: Reading, member: Member): Promise<boolean> {
    const call = reading.tail.then(() => this.welcome(reading, member));
    reading.tail = call;
    return call;
  }

  private async send(reading: Reading, changes: readonly WatchChange[]): Promise<boolean> {
    const definition = this.definitions.get(reading.name);
    if (reading.gone || !definition) {
      return false;
    }
    const first = !reading.ready;
    reading.running = true;
    // The changes a next() that fails was handed: the following call gets them again, with the newer ones.
    let unread: readonly WatchChange[] = [];
    try {
      let result;
      if (first) {
        result = await inOperation({ kind: 'live', name: `live ${reading.name}` }, () =>
          definition.first(reading.query, reading.login),
        );
      } else {
        unread = changes;
        result = await inOperation({ kind: 'live', name: `live ${reading.name}` }, () =>
          definition.next(reading.query, reading.login, reading.kept, changes),
        );
        unread = [];
      }
      if (reading.gone) {
        return false;
      }
      if (result) {
        reading.kept = result.state;
        reading.ready = true;
      }
      for (const member of [...reading.members.values()]) {
        if (member.sent && result) {
          this.emit(reading, member, result.part);
        } else if (!member.sent && reading.ready) {
          this.emit(reading, member, first && result ? result.part : this.wholeOf(reading, definition));
        }
      }
      return result !== null;
    } catch (error) {
      reading.pending.unshift(...unread);
      this.logger.error(`watch ${reading.name} failed: ${error instanceof Error ? error.message : 'unknown error'}`);
      return false;
    } finally {
      reading.running = false;
    }
  }

  private welcome(reading: Reading, member: Member): boolean {
    const definition = this.definitions.get(reading.name);
    if (!definition || !reading.ready || reading.members.get(member.socket.id) !== member) {
      return false;
    }
    if (!member.sent) {
      try {
        this.emit(reading, member, this.wholeOf(reading, definition));
      } catch (error) {
        this.logger.error(`watch ${reading.name} failed: ${error instanceof Error ? error.message : 'unknown error'}`);
        return false;
      }
    }
    return true;
  }

  private wholeOf(reading: Reading, definition: WatchDefinition): unknown {
    return definition.whole?.(reading.kept) ?? { view: reading.kept };
  }

  private emit(reading: Reading, member: Member, part: unknown): void {
    const definition = this.definitions.get(reading.name);
    const payload = definition?.payload?.(reading.query, part) ?? { ...(reading.query as object), part };
    member.sent = true;
    member.socket.emit(reading.name, payload);
  }
}
