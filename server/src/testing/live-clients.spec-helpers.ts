import { StatsPush } from '../api/stats/push';
import { KeptOverview } from '../api/overview/figures/kept-overview';
import { AllTimeFactsService } from '../api/overview/all-time-facts';
import { RunWaitLog } from '../history/waits/run-wait.log';
import { FinalFiguresStore } from '../history/figures/final-figures.store';
import { RunEtaKeeper } from '../pipeline/run-eta-keeper';
import { io, type Socket } from 'socket.io-client';
import type { FlowView, OverviewRange, RunSummary } from '../contract/api';
import type { ListPart } from '../contract/views/live';
import { applyListPart } from '../contract/views/live-parts';
import type { DoneLatelyItem } from '../contract/views/overview/done';
import type { LiveEvents, LiveFlow, LiveLog, LiveRunUsage } from '../contract/views/live';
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
import { filterRuns, type Part, type RunChange, type RunsPage } from '../contract/views/run-list';
import { LiveFlowRooms } from '../api/live-flow-rooms';
import { LiveGateway } from '../api/live.gateway';
import { LivePublisher } from '../api/live-publisher';
import { LivePush } from '../api/overview/live-push';
import type { TestApp } from './test-app';

/** The background work of the gateway: the batches it publishes, the pages it sends to a watcher and the Overview it counts for one. */
let background: jest.SpyInstance<Promise<void>>[] = [];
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

/** The list a dashboard holds for one part and filter: a page from the API or the socket, then `run` events applied to it. */
export class HeldList {
  runs: RunSummary[] = [];
  /** The epics whose subtask rows the list holds. */
  private readonly opened = new Set<string>();
  /** The Done lately items: what GET /overview/done answered, then the `done` events. */
  done: DoneLatelyItem[] = [];

  constructor(
    private readonly app: TestApp,
    readonly part: Part,
    readonly q: string,
  ) {}

  keys(): string[] {
    return this.runs.map((run) => run.key);
  }

  /**
   * What the dashboard does on mount and on every reconnect: GET /runs for the shown part and filter.
   * This mirrors the client; the reconnect reload itself is reproduced in use-runs.test.tsx.
   */
  async reload(): Promise<void> {
    const query = new URLSearchParams({ part: this.part, q: this.q });
    const response = await fetch(`${this.app.url}/runs?${query.toString()}`, { headers: this.app.auth });
    this.runs = ((await response.json()) as RunsPage).runs;
    await this.readSubtasks(this.runs.filter(isEpic));
  }

  /** An opened epic reads its subtask rows with GET /runs?parent=<key>, as use-epic-tasks does. */
  private async readSubtasks(epics: RunSummary[]): Promise<void> {
    for (const epic of epics) {
      const query = new URLSearchParams({ part: 'all', q: '', parent: epic.key });
      const response = await fetch(`${this.app.url}/runs?${query.toString()}`, { headers: this.app.auth });
      this.opened.add(epic.key);
      this.runs = [...this.runs, ...((await response.json()) as RunsPage).runs];
    }
    this.runs = grouped(this.runs);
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

  /** The `runs` event: a page of the Active part with no filter, ignored by any other view. */
  onRuns(page: RunsPage): void {
    if (this.part !== 'active' || this.q !== '') return;
    const kept = this.runs.filter(
      (run) => run.parentKey !== undefined && page.runs.some((top) => top.key === run.parentKey),
    );
    this.runs = grouped([...page.runs, ...kept]);
  }

  /** The `usage` event, by the rule of the dashboard's apply-usage: the row of the run takes the cost, and the epic total when the entry has one. */
  onUsage(entry: LiveRunUsage): void {
    this.runs = this.runs.map((run) =>
      run.key === entry.key ? { ...run, usd: entry.usd, ...(entry.epic ? { epic: entry.epic } : {}) } : run,
    );
  }

  /** The `run` event, by the rule of the dashboard's apply-run-change: changed rows replace or join, removed ones go, the view filters. */
  onRun(change: RunChange): void {
    const removed = new Set(change.removed);
    const changed = new Map(change.rows.map((row) => [row.key, row]));
    const held = this.runs.filter((run) => !removed.has(run.key)).map((run) => changed.get(run.key) ?? run);
    const heldKeys = new Set(held.map((run) => run.key));
    const joined = change.rows.filter(
      (row) =>
        !heldKeys.has(row.key) &&
        !removed.has(row.key) &&
        (row.parentKey === undefined || this.opened.has(row.parentKey)),
    );
    this.runs = grouped(filterRuns([...held, ...joined], this.q, this.part).visible);
  }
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

  /** The `usage` event, by the rule of the dashboard's flow-usage: numbers are replaced on the page's own run and on its task runs, never added. */
  onUsage(entry: LiveRunUsage): void {
    const flow = this.flow;
    if (!flow) return;
    if (entry.key === flow.key) {
      const { tokens, usd, cpuPeak, memPeak } = entry;
      this.flow = {
        ...flow,
        metrics: { ...flow.metrics, tokens, usd, cpuPeak, memPeak },
        ...(entry.epic ? { epic: entry.epic } : {}),
      };
    } else if (flow.tasks?.some((task) => task.run?.key === entry.key)) {
      this.flow = {
        ...flow,
        tasks: flow.tasks.map((task) =>
          task.run?.key === entry.key ? { ...task, run: { ...task.run, usd: entry.usd } } : task,
        ),
      };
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
    socket.on('usage', (entry: LiveRunUsage) => this.onUsage(entry));
    socket.on('events', (entry: LiveEvents) => {
      if (entry.key === this.key) this.events.push(entry);
    });
    socket.on('connect', () => socket.emit('watch', this.key));
    await connect(socket);
    await pass();
    return socket;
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
  socket.on('runs', (page: RunsPage) => held.onRuns(page));
  socket.on('run', (change: RunChange) => held.onRun(change));
  socket.on('usage', (entry: LiveRunUsage) => held.onUsage(entry));
  socket.on('done', (part: ListPart<DoneLatelyItem>) => held.onDone(part));
  let connects = 0;
  socket.on('connect', () => {
    connects += 1;
    if (connects > 1) void track(held.reload());
  });
  await connect(socket);
  await held.reload();
  return socket;
}

export async function connect(socket: Socket): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    socket.once('runs', () => resolve());
    socket.once('connect_error', reject);
    socket.connect();
  });
}

/**
 * Fake time moves the gateway's batch, and the server has sent every publish that batch started: each client has
 * received what it sent (a marker sent after the publishes arrives after every message before it).
 */
export async function published(): Promise<void> {
  // What the change started in the server's writers ends first, and the publishes it makes go out with the batch.
  await idleOwners();
  await jest.advanceTimersByTimeAsync(BATCH_MS);
  // The publishes of that batch read the database and may set owners going again: they end, and their batch goes out.
  await Promise.all(backgroundWork());
  await idleOwners();
  await jest.advanceTimersByTimeAsync(BATCH_MS);
  // What a client sent before its acknowledgement has reached the server, so work the server started on it is counted.
  for (let started = -1; started !== backgroundWork().length;) {
    started = backgroundWork().length;
    await delivered();
    await Promise.all(backgroundWork());
  }
  await delivered();
}

/** The ends of the write chains that a change sets going: the wait log, the estimates it makes the keeper work out, the final figures and the Overview answers. */
async function idleOwners(): Promise<void> {
  const app = served?.app;
  if (!app) return;
  await app.get(RunWaitLog).idle();
  // The keeper stores the estimate of a changed run, which the wait log hears again: both end before the batch goes out.
  await app.get(RunEtaKeeper).idle();
  await app.get(RunWaitLog).idle();
  await app.get(FinalFiguresStore).idle();
  await app.get(AllTimeFactsService).idle();
  await app.get(KeptOverview).idle();
  await app.get(StatsPush).settled();
  await app.get(LivePush).idle();
}

/** The batch is published, and the open pages have made the reads they make on what they received. */
export async function pass(): Promise<void> {
  await published();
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

function backgroundWork(): Promise<void>[] {
  return background.flatMap((spy) => spy.mock.results.map((result) => result.value as Promise<void>));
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
  background = [
    jest.spyOn(LivePublisher.prototype, 'publish'),
    jest.spyOn(LiveFlowRooms.prototype, 'watch'),
    jest.spyOn(LivePush.prototype, 'watch'),
    // The Overview's answer every minute and after a count ends: the one background pass the gateway starts on its own.
    jest.spyOn(LivePush.prototype as unknown as { answerAll(): Promise<void> }, 'answerAll'),
  ];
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
