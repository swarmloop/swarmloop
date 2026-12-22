import { io, type Socket } from 'socket.io-client';
import type { FlowView, OverviewRange, RunSummary } from '../contract/api';
import type { ListPart, ViewPart } from '../contract/views/live';
import { applyListPart, applyViewPart } from '../contract/views/live-parts';
import type { DoneLatelyItem } from '../contract/views/overview/done';
import type { LiveEvents, LiveFlow, LiveLog } from '../contract/views/live';
import {
  applyFlowPart,
  applyLogNote,
  applyLogPart,
  isLogPart,
  LIVE_CHECK_BYTES,
  LIVE_LOG_BYTES,
  shownFromTail,
  type ShownLog,
} from '../contract/views/live-parts';
import type { Part, PartCounts, RunsPage, RunsQuery } from '../contract/views/run-list';
import { LiveGateway } from '../api/live.gateway';
import { LivePush } from '../api/overview/live-push';
import { backgroundWork } from '../core/runtime/background-work';
import type { TestApp } from './test-app';

/** The app the sockets of the spec connect to, and the sockets it opened: the ones a pass waits for. */
let served: TestApp | undefined;
const clients = new Set<Socket>();
/** What the open pages still read on what they received: a pass waits for it too. */
const clientWork = new Set<Promise<unknown>>();
let reading: () => Promise<unknown> = () => Promise.resolve();
/** The gateway's own way of forgetting a socket's Overview watch, kept before any spy wraps it. */
const forgetOverview: (this: LivePush, socketId: string) => void = Reflect.get(LivePush.prototype, 'forget');
/** The waiters of the sockets that asked to stop their Overview, by socket id. */
const forgetting = new Map<string, () => void>();

/** The gateway sends a batch of changes after this long; a spec moves it with fake time. */
export const BATCH_MS = 100;

/** What the server sends on `runs`: the query it answers and the parts of its page that changed. */
export interface RunsEntry {
  query: RunsQuery;
  rows?: ListPart<RunSummary>;
  page?: ViewPart<Omit<RunsPage, 'runs'>>;
}

/** One key for a query, whichever way its fields are ordered. */
function queryKey(query: RunsQuery): string {
  return JSON.stringify([query.part, query.q, query.parent ?? null]);
}

/**
 * The list a dashboard holds for one part and filter: a page from the API, then the parts of its `runs` watch applied
 * to it. The subtask rows of each epic it held come from the epic's own watched view.
 */
export class HeldList {
  /** The rows of each watched query, by its key. */
  private readonly rows = new Map<string, RunSummary[]>();
  /** The rest of the page of each watched query: its counts and cursors. */
  private readonly rests = new Map<string, Omit<RunsPage, 'runs'>>();
  /** The epics whose subtask rows the list holds. */
  private epics: string[] = [];
  /** The Done lately items: what GET /overview/done answered, then the `done` events. */
  done: DoneLatelyItem[] = [];

  constructor(
    private readonly app: TestApp,
    readonly part: Part,
    readonly q: string,
  ) {}

  /** The rows with each epic's subtask rows right after it. */
  get runs(): RunSummary[] {
    const subtasks = this.epics.flatMap((key) => this.rows.get(queryKey(parentView(key))) ?? []);
    return grouped([...(this.rows.get(queryKey(this.view())) ?? []), ...subtasks]);
  }

  keys(): string[] {
    return this.runs.map((run) => run.key);
  }

  /** The counts of the list's own view; none before its page came. */
  get counts(): PartCounts | undefined {
    return this.rests.get(queryKey(this.view()))?.counts;
  }

  /** Every view the list watches: its own, and the subtask rows of each epic it holds. */
  views(): RunsQuery[] {
    return [this.view(), ...this.epics.map(parentView)];
  }

  private view(): RunsQuery {
    return { part: this.part, q: this.q };
  }

  /**
   * What the dashboard does on mount and on every reconnect: GET /runs for the shown part and filter, and for each epic.
   * This mirrors the client; the reconnect reload itself is reproduced in use-runs.test.tsx.
   */
  async reload(): Promise<void> {
    const query = new URLSearchParams({ part: this.part, q: this.q });
    const response = await fetch(`${this.app.url}/runs?${query.toString()}`, { headers: this.app.auth });
    const top = ((await response.json()) as RunsPage).runs;
    this.rows.clear();
    this.rests.clear();
    this.rows.set(queryKey(this.view()), top);
    this.epics = top.filter(isEpic).map((epic) => epic.key);
    for (const key of this.epics) {
      const subtasks = new URLSearchParams({ part: 'all', q: '', parent: key });
      const read = await fetch(`${this.app.url}/runs?${subtasks.toString()}`, { headers: this.app.auth });
      this.rows.set(queryKey(parentView(key)), ((await read.json()) as RunsPage).runs);
    }
  }

  /** Watches every view of the list, as the bridge does on connect: it returns when each has sent its whole page, and a pass waits for it. */
  watch(socket: Socket): Promise<void> {
    const queries = this.views();
    const answered = queries.map(
      (query) =>
        new Promise<void>((resolve) => {
          const listener = (entry: RunsEntry) => {
            if (queryKey(entry.query) === queryKey(query)) {
              socket.off('runs', listener);
              resolve();
            }
          };
          socket.on('runs', listener);
        }),
    );
    socket.emit('runs', queries);
    return track(Promise.all(answered).then(() => undefined));
  }

  /** What the dashboard reads for Done lately: GET /overview/done. */
  async readDone(): Promise<DoneLatelyItem[]> {
    const response = await fetch(`${this.app.url}/overview/done`, { headers: this.app.auth });
    return (await response.json()) as DoneLatelyItem[];
  }

  /** The `done` event: a whole list replaces the held items; a part changes them. */
  onDone(part: ListPart<DoneLatelyItem>): void {
    this.done = applyListPart(this.done, part, (item) => item.key) ?? this.done;
  }

  /** The `runs` message of a view the list watches: its rows part is applied by key; any other view is ignored. */
  onRuns(entry: RunsEntry): void {
    const key = queryKey(entry.query);
    if (!this.views().some((view) => queryKey(view) === key)) return;
    if (entry.rows) this.rows.set(key, applyListPart(this.rows.get(key) ?? null, entry.rows, (row) => row.key) ?? []);
    const rest = entry.page && applyViewPart(this.rests.get(key) ?? null, entry.page);
    if (rest) this.rests.set(key, rest);
  }
}

function parentView(key: string): RunsQuery {
  return { part: 'all', q: '', parent: key };
}

/**
 * The run page a dashboard holds for one run: it watches the run on every connect, as use-live-bridge does, and applies
 * the flow parts the server sends on watch and on every `flow` event, the `log` parts per step (and command), reading the
 * log's tail first when a part does not follow what it holds, and the `events` messages, in order.
 */
export class HeldRunPage {
  flow: FlowView | null = null;
  logs: ShownLog[] = [];
  events: LiveEvents[] = [];
  private logging: Promise<void> = Promise.resolve();
  private watching: Promise<void> = Promise.resolve();

  constructor(
    private readonly app: TestApp,
    readonly key: string,
  ) {}

  /** What the dashboard reads for the page: GET /runs/:key. */
  async read(): Promise<FlowView> {
    const response = await fetch(`${this.app.url}/runs/${this.key}`, { headers: this.app.auth });
    return (await response.json()) as FlowView;
  }

  /** The step window's read: GET /runs/:key/steps/:step. */
  async readStep<T>(step: string): Promise<T> {
    const response = await fetch(`${this.app.url}/runs/${this.key}/steps/${step}`, { headers: this.app.auth });
    return (await response.json()) as T;
  }

  /** The latest log of a step, as the bridge keeps it: one per step, and per command for the checks step. */
  logOf(step: string, command?: number): ShownLog | undefined {
    return this.logs.find((entry) => entry.step === step && entry.command === command);
  }

  /** The tail of a log from the log route, as the dashboard reads it on a gap; null when the route has none. */
  private async readTail(
    step: string,
    command?: number,
  ): Promise<{ text: string; from: number; length: number } | null> {
    const size = command === undefined ? LIVE_LOG_BYTES : LIVE_CHECK_BYTES;
    const query = new URLSearchParams({
      size: String(size),
      ...(command === undefined ? {} : { command: String(command) }),
    });
    const response = await fetch(`${this.app.url}/runs/${this.key}/steps/${step}/log?${query.toString()}`, {
      headers: this.app.auth,
    });
    return response.ok
      ? {
          text: await response.text(),
          from: Number(response.headers.get('x-log-from')),
          length: Number(response.headers.get('x-log-length')),
        }
      : null;
  }

  /** A `log` message by the rule of the dashboard's log follower: a part is applied, or follows a read of the tail when it leaves a gap; a note shows in place of the text. */
  private async takeLog(entry: LiveLog): Promise<void> {
    const held = this.logOf(entry.step, entry.command);
    let next: ShownLog | 'gap';
    if (isLogPart(entry)) {
      next = applyLogPart(held, entry);
      if (next === 'gap') {
        const tail = await this.readTail(entry.step, entry.command);
        next = tail
          ? applyLogPart(shownFromTail(entry.key, entry.step, entry.command, tail.text, tail.from, tail.length), entry)
          : 'gap';
      }
    } else {
      next = applyLogNote(held, entry);
    }
    if (next !== 'gap') {
      this.logs = [...this.logs.filter((item) => item.step !== entry.step || item.command !== entry.command), next];
    }
  }

  /** Connects a socket with a session; every connect, the first included, asks to watch the run. */
  async open(sockets: Socket[]): Promise<Socket> {
    const socket = await newSocket(this.app, sockets);
    socket.on('flow', (part: LiveFlow) => {
      if (part.key === this.key) this.flow = applyFlowPart(this.flow, part);
    });
    socket.on('log', (entry: LiveLog) => {
      if (entry.key === this.key) this.logging = track(this.logging.then(() => this.takeLog(entry)));
    });
    socket.on('events', (entry: LiveEvents) => {
      if (entry.key === this.key) this.events.push(entry);
    });
    socket.on('connect', () => this.watch(socket));
    await connect(socket);
    await this.watched();
    await pass();
    return socket;
  }

  /**
   * Asks the socket to watch the run; the answer comes after the flow is sent, so once it is in, the flow is applied.
   * A reconnect's whole page is applied before a pass ends: the ack comes after the page on the same socket.
   */
  private watch(socket: Socket): void {
    this.watching = track(acknowledged(socket, 'watch', this.key));
  }

  /** Resolves once the last watch of the socket is answered, so the flow the server sent with it is applied. */
  watched(): Promise<void> {
    return this.watching;
  }
}

/** Longer than any fake hour: the server's ping timers are moved by fake time, so a spec that moves it far would drop every socket. */
const QUIET_MS = 24 * 3_600_000;

export async function newSocket(app: TestApp, sockets: Socket[]): Promise<Socket> {
  // The handshake tells the client these values too, so neither side pings or times out while the spec moves the clock.
  const engine = app.app.get(LiveGateway).server.engine as unknown as {
    opts: { pingInterval: number; pingTimeout: number };
  };
  engine.opts.pingInterval = QUIET_MS;
  engine.opts.pingTimeout = QUIET_MS;
  const socket = io(app.url, {
    transports: ['websocket'],
    extraHeaders: await app.sessionCookie('person'),
    autoConnect: false,
  });
  sockets.push(socket);
  clients.add(socket);
  socket.on('delivered', (acknowledge: () => void) => acknowledge());
  served = app;
  return socket;
}

/** A socket with a session, feeding `held` as the dashboard does; every connect reads the view again. */
export async function open(app: TestApp, sockets: Socket[], held: HeldList): Promise<Socket> {
  const socket = await newSocket(app, sockets);
  socket.on('runs', (entry: RunsEntry) => held.onRuns(entry));
  socket.on('done', (part: ListPart<DoneLatelyItem>) => held.onDone(part));
  let connects = 0;
  socket.on('connect', () => {
    connects += 1;
    if (connects > 1) void track(held.reload().then(() => held.watch(socket)));
  });
  await connect(socket);
  await held.reload();
  await held.watch(socket);
  return socket;
}

export async function connect(socket: Socket): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    socket.once('done', () => resolve());
    socket.once('connect_error', reject);
    socket.connect();
  });
}

/** Emits a message with its acknowledgement; it returns when the ack comes, or when the socket disconnects first. */
function acknowledged(socket: Socket, name: string, query: unknown): Promise<void> {
  return new Promise<void>((resolve) => {
    const settle = () => {
      socket.off('disconnect', settle);
      resolve();
    };
    socket.once('disconnect', settle);
    socket.emit(name, query, settle);
  });
}

/**
 * Fake time moves the gateway's batch, and the server has sent every publish that batch started: each client has
 * received what it sent (a marker sent after the publishes arrives after every message before it).
 */
export async function published(): Promise<void> {
  await sendBatches(idleOwners);
}

/** The batches of a change: the server's work ends before each batch goes out, and the clients' markers come last. */
async function sendBatches(waitForWork: () => Promise<void>): Promise<void> {
  // What the change started in the server's writers ends first, and the publishes it makes go out with the batch.
  await waitForWork();
  await jest.advanceTimersByTimeAsync(BATCH_MS);
  // The publishes of that batch read the database and may set owners going again: they end, and their batch goes out.
  await waitForWork();
  await jest.advanceTimersByTimeAsync(BATCH_MS);
  // What a client sent before its acknowledgement has reached the server, so work the server started on it is counted.
  await delivered();
  await waitForWork();
  await delivered();
}

/** The background work a change sets going ends, the work it queues included, before the batch goes out. */
async function idleOwners(): Promise<void> {
  if (!served) return;
  await served.settled();
}

/** The gateway's own work: the publishes of the batches. A driver a spec holds does not hold up the batch that goes out. */
function gatewayWork(): Promise<void> {
  return backgroundWork.settle((entry) => entry.owner.name === 'LiveGateway');
}

/** The batch is published, and the open pages have made the reads they make on what they received. */
export async function pass(): Promise<void> {
  await published();
  await readsEnd();
}

/**
 * A pass for a state that work holds on purpose, such as a driver a spec keeps running: the batch goes out without
 * waiting for that work, which is not settled while it is held.
 */
export async function passWhileHeld(): Promise<void> {
  await sendBatches(gatewayWork);
  await readsEnd();
}

async function readsEnd(): Promise<void> {
  while (clientWork.size > 0) await Promise.all([...clientWork]);
  await reading();
}

/** What a client does on a message, such as a read on a reconnect: a pass waits for it. */
function track<T>(work: Promise<T>): Promise<T> {
  clientWork.add(work);
  const done = () => void clientWork.delete(work);
  work.then(done, done);
  return work;
}

/** The pages a spec has open tell the pass how to wait for the reads they make on what they receive. */
export function readingOf(settle: () => Promise<unknown>): void {
  reading = settle;
}

/**
 * Every connected client has received what the server sent it so far, and the server has heard what each client sent
 * back: the server sends each a marker the client acknowledges. Messages of one socket keep their order, so the
 * marker comes after every message before it and the acknowledgement after every answer to them, a pong included.
 */
export async function delivered(): Promise<void> {
  const server = served?.app.get(LiveGateway).server.sockets.sockets;
  const markers = [...clients]
    .filter((client) => client.connected && server?.has(client.id as string))
    .map(
      (client) =>
        new Promise<void>((resolve) => {
          const settle = () => {
            client.off('disconnect', settle);
            resolve();
          };
          // A client that leaves before it acknowledges has nothing more to receive.
          client.once('disconnect', settle);
          (server?.get(client.id as string) as unknown as Socket).emit('delivered', settle);
        }),
    );
  await Promise.all(markers);
}

/** A socket asks for the Overview of a range; it returns when the server's answer has come, however long that takes. */
export async function askOverview(socket: Socket, query: { range: OverviewRange; tz: number }): Promise<void> {
  const answered = new Promise<void>((resolve) => socket.once('overview', () => resolve()));
  socket.emit('overview', query);
  await answered;
}

/** A socket watches a read by name; it returns the first message of that name, the whole view. */
export async function watch(socket: Socket, name: string, query: unknown): Promise<unknown> {
  const answered = new Promise<unknown>((resolve) => socket.once(name, resolve));
  socket.emit(name, query);
  return answered;
}

/** A socket asks for the Stats of some days; it returns when the server's answer has come. */
export async function askStats(socket: Socket, query: { days: number; tz: number }): Promise<void> {
  const answered = new Promise<void>((resolve) => socket.once('stats', () => resolve()));
  socket.emit('stats', query);
  await answered;
}

/** A socket says it shows no Overview any more; it returns when the server has forgotten the socket's watch. */
export async function stopOverview(socket: Socket): Promise<void> {
  const forgotten = new Promise<void>((resolve) => forgetting.set(socket.id as string, resolve));
  socket.emit('overview', null);
  await forgotten;
}

/** Timers are the only thing faked, from before the app starts, so no real batch timer is pending. */
export function fakeBatchTimer(): void {
  clients.clear();
  served = undefined;
  reading = () => Promise.resolve();
  jest.spyOn(LivePush.prototype, 'forget').mockImplementation(function (this: LivePush, socketId: string) {
    forgetOverview.call(this, socketId);
    forgetting.get(socketId)?.();
    forgetting.delete(socketId);
  });
  jest.useFakeTimers({
    doNotFake: [
      'Date',
      'hrtime',
      'nextTick',
      'performance',
      'queueMicrotask',
      'setImmediate',
      'clearImmediate',
      'setInterval',
      'clearInterval',
    ],
  });
}

function isEpic(run: RunSummary): boolean {
  return run.parentKey === undefined && Object.values(run.taskCounts ?? {}).some((count) => count > 0);
}

/** The rows with each epic's subtask rows right after it, as the list shows them. */
function grouped(rows: RunSummary[]): RunSummary[] {
  const tops = rows.filter((run) => run.parentKey === undefined);
  return tops.flatMap((top) => [top, ...rows.filter((run) => run.parentKey === top.key)]);
}
