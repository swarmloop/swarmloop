import { Injectable, Logger } from '@nestjs/common';
import type { BacklogChange, LiveChange } from './change';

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
  /** What changed since the state; null when nothing did. */
  next: (query: unknown, login: string | null, state: unknown) => Promise<WatchResult | null>;
  /** True when a batch of changes can move the answer of the watch with this query. */
  heeds?: (changes: LiveChange[], backlogChanges: BacklogChange[], query: unknown) => boolean;
  /** The message a part is sent in; the query words and the part when absent. */
  payload?: (query: unknown, part: unknown) => unknown;
}

interface Held {
  socket: WatchSocket;
  name: string;
  query: unknown;
  kept: unknown;
  /** True once a first part was sent. */
  ready: boolean;
  gone: boolean;
  /** The calls of this watch run one after another, so its parts keep their order. */
  tail: Promise<unknown>;
  /** The call that has not started yet. A call asked for before it starts reads the answer as of its own start, so it is this one. */
  queued: Promise<boolean> | null;
}

/** The names whose watches are held for each query; every other name holds one watch for each socket. */
const PER_QUERY = new Set(['runs', 'step']);

function watchKey(name: string, query: unknown): string {
  return PER_QUERY.has(name) ? `${name}\u0000${JSON.stringify(query)}` : name;
}

/** The one registry of watched reads: what each socket watches, its state, and the parts sent to it. */
@Injectable()
export class LiveWatches {
  private readonly logger = new Logger(LiveWatches.name);
  private readonly definitions = new Map<string, WatchDefinition>();
  private readonly sockets = new Map<string, WatchSocket>();
  private readonly held = new Map<string, Map<string, Held>>();

  connect(socket: WatchSocket): void {
    this.sockets.set(socket.id, socket);
  }

  /** Ends the watches of a socket by name (every query of `runs` and `step`), or all of them and the socket itself when no name is given. */
  forget(socketId: string, name?: string): void {
    const watches = this.held.get(socketId);
    for (const [key, watch] of watches ?? []) {
      if (name === undefined || watch.name === name) {
        watch.gone = true;
        watches?.delete(key);
      }
    }
    if (name === undefined) {
      this.held.delete(socketId);
      this.sockets.delete(socketId);
    }
  }

  define(name: string, definition: WatchDefinition): void {
    this.definitions.set(name, definition);
  }

  /**
   * Starts a watch, replacing the socket's watch of the same name (and query for `runs` and `step`), and sends the whole
   * view. Resolves true when a part was sent to the socket, false when none was.
   */
  watch(socketId: string, name: string, query: unknown): Promise<boolean> {
    const socket = this.sockets.get(socketId);
    if (!socket || !this.definitions.has(name)) {
      return Promise.resolve(false);
    }
    const watches = this.held.get(socketId) ?? new Map<string, Held>();
    this.held.set(socketId, watches);
    const key = watchKey(name, query);
    const replaced = watches.get(key);
    if (replaced) {
      replaced.gone = true;
    }
    const watch: Held = {
      socket,
      name,
      query,
      kept: undefined,
      ready: false,
      gone: false,
      tail: Promise.resolve(),
      queued: null,
    };
    watches.set(key, watch);
    return this.step(watch);
  }

  /** Works out the answer of each matching watch of the name again and sends only the parts that changed. */
  refresh(name: string, match?: (query: unknown) => boolean): Promise<void> {
    return this.stepAll(name, (query) => match?.(query) ?? true);
  }

  /** Refreshes the watches whose definition heeds the batch. */
  async onBatch(changes: LiveChange[], backlogChanges: BacklogChange[]): Promise<void> {
    const names = [...this.definitions].filter(([, definition]) => definition.heeds).map(([name]) => name);
    await Promise.all(
      names.map((name) =>
        this.stepAll(name, (query) => this.definitions.get(name)?.heeds?.(changes, backlogChanges, query) === true),
      ),
    );
  }

  watching(name: string): boolean {
    return this.all().some((watch) => watch.name === name);
  }

  /** Sends to the sockets of one login. */
  toPerson(login: string | null, event: string, payload: unknown): void {
    for (const socket of this.sockets.values()) {
      if (socket.login === login) {
        socket.emit(event, payload);
      }
    }
  }

  private all(): Held[] {
    return [...this.held.values()].flatMap((watches) => [...watches.values()]);
  }

  private async stepAll(name: string, matches: (query: unknown) => boolean): Promise<void> {
    const due = this.all().filter((watch) => watch.name === name && matches(watch.query));
    await Promise.all(due.map((watch) => this.step(watch)));
  }

  /**
   * One call of a watch's definition after the calls before it: the whole view until one was sent, then what changed.
   * A call asked for while another waits to start is that one, so a slow read never leaves a queue behind it.
   */
  private step(watch: Held): Promise<boolean> {
    if (watch.queued) {
      return watch.queued;
    }
    const call = watch.tail.then(() => {
      watch.queued = null;
      return this.send(watch);
    });
    watch.queued = call;
    watch.tail = call;
    return call;
  }

  private async send(watch: Held): Promise<boolean> {
    const definition = this.definitions.get(watch.name);
    if (watch.gone || !definition) {
      return false;
    }
    const { login } = watch.socket;
    try {
      const result = watch.ready
        ? await definition.next(watch.query, login, watch.kept)
        : await definition.first(watch.query, login);
      if (!result || watch.gone) {
        return false;
      }
      watch.kept = result.state;
      watch.ready = true;
      const payload = definition.payload?.(watch.query, result.part) ?? {
        ...(watch.query as object),
        part: result.part,
      };
      watch.socket.emit(watch.name, payload);
      return true;
    } catch (error) {
      this.logger.error(`watch ${watch.name} failed: ${error instanceof Error ? error.message : 'unknown error'}`);
      return false;
    }
  }
}
