import type { Socket } from 'socket.io-client';
import { applyChat, applyItems, applySummaries } from '../contract/backlog/apply-part';
import type { BacklogSubtaskView, BacklogView } from '../contract/backlog/backlog';
import type { BacklogChatView, LiveBacklog } from '../contract/backlog/chat';
import type { ViewPart } from '../contract/views/live';
import { applyViewPart } from '../contract/views/live-parts';
import type { DoneLatelyItem } from '../contract/views/overview/done';
import type { StatsView } from '../contract/views/stats';
import type { OverviewView } from '../contract/views/overview/period';
import type { RunChange, RunsPage } from '../contract/views/run-list';
import type { LiveRunUsage } from '../contract/views/live';
import { BACKLOG, EPIC } from './live-pages-scenario.spec-helpers';
import {
  askOverview,
  askStats,
  connect,
  HeldList,
  HeldRunPage,
  newSocket,
  open,
  pass,
  readingOf,
} from './live-clients.spec-helpers';
import { RouteReads } from './route-reads.spec-helpers';
import { opened, shownBacklog, shownBacklogs, type ShownBacklog } from './shown-backlog.spec-helpers';
import { shownRunPage, shownRuns } from './shown-runs.spec-helpers';
import { shownDone, shownOverview, shownStats, TZ, type ShownDone, type ShownStats } from './shown-views.spec-helpers';
import type { TestApp } from './test-app';

export type PageName = 'backlog' | 'backlogs' | 'overview' | 'stats' | 'done' | 'active' | 'all' | 'epic';

/**
 * One page a person has open, with its own socket. Like every page of the dashboard it carries the header's planner
 * button, which reads the backlogs list when the socket connects again and never the backlog page or its chat.
 */
abstract class OpenPage {
  readonly reads: RouteReads;
  /** The characters of the socket messages this page received. */
  socketBytes = 0;
  protected socket!: Socket;
  private effects: Promise<void> = Promise.resolve();
  private connects = 0;

  constructor(
    protected readonly app: TestApp,
    protected readonly sockets: Socket[],
  ) {
    this.reads = new RouteReads(app);
  }

  /** Opens the socket and reads what a mount reads. */
  abstract open(): Promise<void>;
  /** What the page holds now, of the same shape as `shown`. */
  abstract held(): unknown;
  /** What the page shows after a reload. */
  abstract shown(): Promise<unknown>;

  get bytes(): number {
    return this.socketBytes + this.reads.bytes;
  }

  resetBytes(): void {
    this.socketBytes = 0;
    this.reads.bytes = 0;
  }

  /** Waits for every read the page started, and for those they start. */
  async settle(): Promise<void> {
    for (let seen = this.effects; ; seen = this.effects) {
      await seen;
      if (seen === this.effects) return;
    }
  }

  /** Connects the socket again and reads what a reconnect reads. */
  async reopen(): Promise<void> {
    await connect(this.socket);
  }

  protected later(work: () => Promise<void>): void {
    this.effects = this.effects.then(work);
  }

  /** Follows the socket: counts its messages, hands the `backlog` events on and reads again on a reconnect. */
  protected follow(socket: Socket, connected = false): void {
    this.socket = socket;
    this.connects = connected ? 1 : 0;
    socket.onAny((_event: string, ...args: unknown[]) => {
      this.socketBytes += JSON.stringify(args).length;
    });
    socket.on('backlog', (entry: LiveBacklog) => this.onBacklog(entry));
    socket.on('connect', () => {
      this.connects += 1;
      if (this.connects > 1) this.later(() => this.remount());
    });
  }

  /** What a page does with a `backlog` event; the planner button's list is not modelled beside the pages that show it. */
  protected onBacklog(_entry: LiveBacklog): void {}

  protected async readBacklogList(): Promise<void> {
    await shownBacklogs(this.reads);
  }

  /** What a reconnect reads: the backlogs list, as the planner button does. */
  protected async remount(): Promise<void> {
    await this.readBacklogList();
  }
}

/**
 * The backlog page with its chat: read once and again after a reconnect; a `backlog` event is applied to what the page
 * holds, and an action's answer replaces what it answered.
 */
class BacklogPage extends OpenPage {
  private page: ShownBacklog | null = null;

  async open(): Promise<void> {
    this.follow(await newSocket(this.app, this.sockets));
    await connect(this.socket);
    await this.readBacklogPage();
  }

  held(): ShownBacklog | null {
    return this.page;
  }

  shown(): Promise<ShownBacklog> {
    return shownBacklog(new RouteReads(this.app), BACKLOG);
  }

  protected async readBacklogPage(): Promise<void> {
    this.page = await shownBacklog(this.reads, BACKLOG, this.page);
  }

  protected override async remount(): Promise<void> {
    await Promise.all([super.remount(), this.readBacklogPage()]);
  }

  /**
   * What an event of this backlog changes: the chat, the items of the page, the descriptions it carries, the decisions
   * it adds, and the subtask lines of an epic whose row it carries, which are read again.
   */
  protected override onBacklog(entry: LiveBacklog): void {
    if (entry.backlog !== BACKLOG) return;
    this.later(async () => {
      const held = this.page;
      if (!held) return;
      const chat = applyChat(held.chat, entry);
      const { items } = entry;
      if (!items) {
        this.page = { ...held, chat };
        return;
      }
      const gone = new Set(items.removedTasks);
      const descriptions = Object.fromEntries([
        ...Object.entries(held.descriptions).filter(([slug]) => !gone.has(slug)),
        ...items.descriptions.map((detail) => [detail.slug, detail.description] as const),
      ]);
      const decisions =
        held.decisions.length < items.decisionCount ? [...held.decisions, ...items.decisions] : held.decisions;
      const view = applyItems(held.view, items);
      const epics = items.tasks.filter((task) => Object.keys(task.subtaskCounts).length > 0);
      const lines = await Promise.all(
        epics.map((task) => this.reads.json<BacklogSubtaskView[]>(`/backlogs/${BACKLOG}/tasks/${task.slug}/subtasks`)),
      );
      const subtaskLines = Object.fromEntries([
        ...Object.entries(held.subtaskLines).filter(([slug]) => !gone.has(slug)),
        ...epics.map((task, index) => [task.slug, lines[index]] as const).filter(([, found]) => found.length > 0),
      ]);
      this.page = { view, chat, descriptions, decisions, subtaskLines };
    });
  }

  /** The backlog view an action answered with, kept until the next read; what opens is read through its routes. */
  onView(view: BacklogView): void {
    if (!this.page) return;
    this.later(async () => {
      if (this.page) this.page = await opened(this.reads, BACKLOG, view, this.page.chat, this.page);
    });
  }

  /** The chat a message answered with, kept until the next read. */
  onChat(chat: BacklogChatView): void {
    if (this.page) this.page = { ...this.page, chat };
  }
}

/** The backlogs list: read once and again after a reconnect; a `backlog` event's summary and message time are applied to it. */
class BacklogsPage extends OpenPage {
  private list: Awaited<ReturnType<typeof shownBacklogs>> = [];

  async open(): Promise<void> {
    this.follow(await newSocket(this.app, this.sockets));
    await connect(this.socket);
    await this.readBacklogList();
  }

  held(): typeof this.list {
    return this.list;
  }

  shown(): ReturnType<typeof shownBacklogs> {
    return shownBacklogs(new RouteReads(this.app));
  }

  protected override async readBacklogList(): Promise<void> {
    this.list = await shownBacklogs(this.reads);
  }

  protected override onBacklog(entry: LiveBacklog): void {
    this.later(async () => {
      this.list = applySummaries(this.list, entry);
    });
  }
}

/** The Overview of the range all: the view the socket sends. */
class OverviewPage extends OpenPage {
  private view: OverviewView | null = null;

  async open(): Promise<void> {
    const socket = await newSocket(this.app, this.sockets);
    socket.on('overview', (entry: { part: ViewPart<OverviewView> }) => {
      this.view = applyViewPart(this.view, entry.part) ?? this.view;
    });
    this.follow(socket);
    await connect(socket);
    await askOverview(socket, { range: 'all', tz: TZ });
  }

  held(): OverviewView | null {
    return this.view;
  }

  shown(): Promise<OverviewView> {
    return shownOverview(new RouteReads(this.app), 'all');
  }

  override async reopen(): Promise<void> {
    const answered = new Promise<void>((resolve) => this.socket.once('overview', () => resolve()));
    this.socket.once('connect', () => this.socket.emit('overview', { range: 'all', tz: TZ }));
    await connect(this.socket);
    await pass();
    await answered;
  }

  protected override async remount(): Promise<void> {
    await Promise.all([super.remount(), shownOverview(this.reads, 'all')]);
  }
}

/** A page with a run list of the dashboard's: the rows of one part, read again on a reconnect, then `run` events applied. */
class ListPage extends OpenPage {
  readonly list: HeldList;

  constructor(app: TestApp, sockets: Socket[], part: 'active' | 'all') {
    super(app, sockets);
    this.list = new HeldList(app, part, '');
  }

  async open(): Promise<void> {
    this.follow(await open(this.app, this.sockets, this.list), true);
  }

  held(): HeldList['runs'] {
    return this.list.runs;
  }

  shown(): ReturnType<typeof shownRuns> {
    return shownRuns(new RouteReads(this.app), this.list.part);
  }

  override async reopen(): Promise<void> {
    await connect(this.socket);
    await pass();
  }
}

/** Done lately: the items of the `done` events, each with the merge request link it carries. */
class DonePage extends OpenPage {
  private readonly list: HeldList;

  constructor(app: TestApp, sockets: Socket[]) {
    super(app, sockets);
    this.list = new HeldList(app, 'active', '');
  }

  async open(): Promise<void> {
    this.follow(await open(this.app, this.sockets, this.list), true);
    this.list.onDone({ items: await this.reads.json<DoneLatelyItem[]>('/overview/done') });
  }

  held(): ShownDone {
    return {
      items: this.list.done,
      firstMergeRequests: Object.fromEntries(this.list.done.map((item) => [item.key, item.mergeRequest])),
    };
  }

  shown(): Promise<ShownDone> {
    return shownDone(new RouteReads(this.app));
  }

  override async reopen(): Promise<void> {
    await connect(this.socket);
    await pass();
  }
}

/**
 * The Stats page with its glance: the figures from the `stats` messages, applied as parts, and the active runs from the
 * live list. Nothing is read again on a change; a reconnect watches again and gets the whole view.
 */
class StatsPage extends OpenPage {
  private readonly rows: HeldList;
  private stats: StatsView | null = null;

  constructor(app: TestApp, sockets: Socket[]) {
    super(app, sockets);
    this.rows = new HeldList(app, 'active', '');
  }

  async open(): Promise<void> {
    const socket = await newSocket(this.app, this.sockets);
    socket.on('runs', (page: RunsPage) => this.rows.onRuns(page));
    socket.on('run', (change: RunChange) => this.rows.onRun(change));
    socket.on('usage', (entry: LiveRunUsage) => this.rows.onUsage(entry));
    socket.on('stats', (entry: { part: ViewPart<StatsView> }) => {
      this.stats = applyViewPart(this.stats, entry.part) ?? this.stats;
    });
    this.follow(socket);
    await connect(socket);
    await askStats(socket, { days: 0, tz: TZ });
  }

  held(): ShownStats | null {
    return this.stats ? { stats: this.stats, activeRuns: this.rows.runs } : null;
  }

  shown(): Promise<ShownStats> {
    return shownStats(new RouteReads(this.app));
  }

  override async reopen(): Promise<void> {
    const answered = new Promise<void>((resolve) => this.socket.once('stats', () => resolve()));
    this.socket.once('connect', () => this.socket.emit('stats', { days: 0, tz: TZ }));
    await connect(this.socket);
    await pass();
    await answered;
  }
}

/** A watched epic run page: the flow parts the server sends. */
class EpicPage extends OpenPage {
  private readonly page: HeldRunPage;

  constructor(app: TestApp, sockets: Socket[]) {
    super(app, sockets);
    this.page = new HeldRunPage(app, EPIC);
  }

  async open(): Promise<void> {
    this.follow(await this.page.open(this.sockets), true);
  }

  held(): HeldRunPage['flow'] {
    return this.page.flow;
  }

  shown(): ReturnType<typeof shownRunPage> {
    return shownRunPage(new RouteReads(this.app), EPIC);
  }

  /** The page the socket feeds, for a spec that checks what the messages carry. */
  get flowPage(): HeldRunPage {
    return this.page;
  }

  get watching(): Socket {
    return this.socket;
  }
}

/** What every open page holds, or shows after a reload. */
export type PagesState = Record<PageName, unknown>;

export type ChangeName =
  | 'task edit'
  | 'pause'
  | 'decision'
  | 'chat message'
  | 'planner turn'
  | 'subtask step'
  | 'run done'
  | 'after a minute'
  | 'reconnect';

/**
 * What the current code leaves different from a reload after a change, as `page` or `page.field`, until the page reads
 * again. A task that makes these pages follow the change removes its entry; none is left.
 */
export const STALE_ON_CURRENT_CODE: Partial<Record<ChangeName, string[]>> = {};

/** The state of every page without the parts listed, which a page is known to hold stale. */
function without(state: PagesState, gaps: string[]): PagesState {
  const kept: Record<string, unknown> = { ...state };
  for (const gap of gaps) {
    const [page, field] = gap.split('.');
    if (field === undefined) {
      delete kept[page];
    } else {
      const { [field]: _gap, ...rest } = kept[page] as Record<string, unknown>;
      kept[page] = rest;
    }
  }
  return kept as PagesState;
}

/** The pages a person has open, each with its own socket, doing on the live events what the dashboard does today. */
export class LivePages {
  readonly sockets: Socket[] = [];
  readonly backlog: BacklogPage;
  readonly epic: EpicPage;
  private readonly pages: Record<PageName, OpenPage>;

  constructor(private readonly app: TestApp) {
    this.backlog = new BacklogPage(app, this.sockets);
    this.epic = new EpicPage(app, this.sockets);
    this.pages = {
      backlog: this.backlog,
      backlogs: new BacklogsPage(app, this.sockets),
      overview: new OverviewPage(app, this.sockets),
      stats: new StatsPage(app, this.sockets),
      done: new DonePage(app, this.sockets),
      active: new ListPage(app, this.sockets, 'active'),
      all: new ListPage(app, this.sockets, 'all'),
      epic: this.epic,
    };
    readingOf(() => this.reads());
  }

  private each(): [PageName, OpenPage][] {
    return Object.entries(this.pages) as [PageName, OpenPage][];
  }

  async open(): Promise<void> {
    for (const [, page] of this.each()) await page.open();
    await this.settle();
  }

  /** Every read the pages started has ended. */
  async settle(): Promise<void> {
    await pass();
    await this.reads();
  }

  /** The reads the pages started on what they received, and those the reads start. */
  private reads(): Promise<unknown> {
    return Promise.all(this.each().map(([, page]) => page.settle()));
  }

  held(): PagesState {
    return Object.fromEntries(this.each().map(([name, page]) => [name, page.held()])) as PagesState;
  }

  async shown(): Promise<PagesState> {
    const states = await Promise.all(this.each().map(async ([name, page]) => [name, await page.shown()] as const));
    return Object.fromEntries(states) as PagesState;
  }

  /** What every page holds and what a reload shows, after the changes named, without the parts the current code leaves stale for them. */
  async compare(...changes: ChangeName[]): Promise<{ held: PagesState; shown: PagesState }> {
    const gaps = changes.flatMap((change) => STALE_ON_CURRENT_CODE[change] ?? []);
    return { held: without(this.held(), gaps), shown: without(await this.shown(), gaps) };
  }

  /** What an action of the person answered with: the backlog page keeps it, as the dashboard does. */
  answered(answer: BacklogView | BacklogChatView): void {
    if ('tasks' in answer) this.backlog.onView(answer);
    else this.backlog.onChat(answer);
  }

  /** The sockets close while `work` happens, then every page connects again and reads what a reconnect reads. */
  async awayDuring(work: () => Promise<void>): Promise<void> {
    for (const socket of this.sockets) socket.disconnect();
    await work();
    for (const [, page] of this.each()) await page.reopen();
    await this.settle();
  }

  /** The characters each page received since the last reset: its socket messages plus the reads it made. */
  bytes(): Record<PageName, number> {
    return Object.fromEntries(this.each().map(([name, page]) => [name, page.bytes])) as Record<PageName, number>;
  }

  resetBytes(): void {
    for (const [, page] of this.each()) page.resetBytes();
  }
}
