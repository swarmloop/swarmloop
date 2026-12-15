import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { storeRun } from './store-run.spec-helpers';
import type { Socket } from 'socket.io-client';
import type { OverviewRange, OverviewView, RunSummary } from '../contract/api';
import type { BacklogMessageView, LiveBacklog } from '../contract/backlog/chat';
import type { ViewPart } from '../contract/views/live';
import { applyViewPart } from '../contract/views/live-parts';
import type { PartCounts, RunChange, RunsPage } from '../contract/views/run-list';
import type { ServerState } from '../contract/states/server-pause';
import { PeopleService } from '../auth/people/people.service';
import { BacklogRepository, type BacklogTaskRecord } from '../history/backlog/backlog.repository';
import { DocumentRepository } from '../history/documents/document.repository';
import { AgentCallRepository } from '../history/agent-calls/agent-call.repository';
import { seedCall } from '../history/agent-calls/agent-call.spec-helpers';
import { StepStatEntity } from '../history/entities';
import { RunRepository } from '../history/runs/run.repository';
import { writeRunState } from '../history/run-state';
import { LiveHub } from '../live/live.hub';
import { ContainerGate } from '../sandbox/containers/container-gate';
import { seedFinished } from '../api/done-lately/done-lately.spec-helpers';
import {
  askOverview,
  connect,
  fakeBatchTimer,
  HeldList,
  newSocket,
  open,
  pass,
  stopOverview,
} from './live-clients.spec-helpers';
import { remember } from './runs.spec-helpers';
import { createTestApp, type TestApp } from './test-app';

const KEY = 'PROJ-930';
const NOW = '2026-11-21T10:00:00Z';

/**
 * What the dashboard's live bridge keeps besides the lists, by the rules of use-live-bridge: the counts, the stamp that moves
 * when a run's status changes or a run goes (Overview and Stats reload on it), a stamp per backlog that moves when its
 * conversation or a labelled run's shown state changes, and the pause flag.
 */
class HeldShell {
  counts: PartCounts = { active: 0, 'needs-you': 0, working: 0, done: 0, planned: 0, all: 0 };
  statusStamp = 0;
  backlogStamps: Record<string, number> = {};
  /** Per backlog, the time of the newest message a `backlog` event carried: what the Planner dot compares with the last open. */
  lastMessageAt: Record<string, string> = {};
  paused = false;
  active: RunSummary[] = [];
  /** The title the history page shows, from the held rows. */
  titles = new Map<string, string>();
  private readonly statuses = new Map<string, string>();
  private readonly labelled = new Map<string, string>();

  constructor(private readonly app: TestApp) {}

  async open(sockets: Socket[]): Promise<Socket> {
    const socket = await newSocket(this.app, sockets);
    socket.on('runs', (page: RunsPage) => {
      page.runs.forEach((run) => this.statuses.set(run.key, run.status));
      page.runs.forEach((run) => this.titles.set(run.key, run.title));
      this.counts = page.counts;
      this.active = page.runs;
    });
    socket.on('run', (change) => this.onRun(change));
    socket.on('backlog', (entry: LiveBacklog) => {
      this.bump([entry.backlog]);
      if (entry.message) this.lastMessageAt[entry.backlog] = entry.message.createdAt;
    });
    socket.on('server', (state: ServerState) => (this.paused = state.paused));
    await connect(socket);
    await pass();
    return socket;
  }

  private onRun(change: RunChange): void {
    const moved =
      change.removed.some((key) => this.statuses.delete(key)) ||
      change.rows.some((run) => this.statuses.get(run.key) !== run.status);
    change.rows.forEach((run) => this.statuses.set(run.key, run.status));
    change.rows.forEach((run) => this.titles.set(run.key, run.title));
    if (moved) this.statusStamp += 1;
    for (const run of change.rows) {
      if (!run.backlog) continue;
      const shown = JSON.stringify([run.status, run.state, run.currentStep, run.backlog]);
      if (this.labelled.get(run.key) !== shown) this.bump([run.backlog.name]);
      this.labelled.set(run.key, shown);
    }
    this.counts = change.counts;
  }

  private bump(names: string[]): void {
    for (const name of names) this.backlogStamps[name] = (this.backlogStamps[name] ?? 0) + 1;
  }
}

/** The account button of the dashboard: it reads `/auth/me` on a connect that follows an earlier one, as account.tsx does. */
class HeldAccount {
  me: { user: string | null; avatarUrl?: string | null } | null = null;
  /** The latest read the client started on a connect. */
  reading: Promise<void> = Promise.resolve();
  private connects = 0;

  constructor(
    private readonly app: TestApp,
    private readonly cookie: string,
  ) {}

  async open(sockets: Socket[]): Promise<Socket> {
    const socket = await newSocket(this.app, sockets);
    socket.on('connect', () => {
      this.connects += 1;
      if (this.connects > 1) this.reading = this.read();
    });
    await connect(socket);
    await pass();
    return socket;
  }

  async read(): Promise<void> {
    const response = await fetch(`${this.app.url}/auth/me`, { headers: { cookie: this.cookie } });
    this.me = (await response.json()) as typeof this.me;
  }
}

describe('the shell follows the server', () => {
  let app: TestApp;
  const sockets: Socket[] = [];

  beforeEach(async () => {
    fakeBatchTimer();
    app = await createTestApp({ socket: true });
  });

  afterEach(async () => {
    jest.useRealTimers();
    for (const socket of sockets.splice(0)) socket.close();
    await app.close();
  });

  const runs = () => app.app.get(RunRepository);

  async function start(key = KEY): Promise<void> {
    await remember(runs(), app.app.get(DocumentRepository), key, 'implement', 'running');
  }

  async function moveTo(status: string, currentStep: string, key = KEY): Promise<void> {
    const run = (await runs().findRun(key))!;
    writeRunState(run, { status, currentStep });
    await storeRun(runs(), run);
    await pass();
  }

  async function read(part: string): Promise<RunsPage> {
    const response = await fetch(`${app.url}/runs?part=${part}&q=`, { headers: app.auth });
    return (await response.json()) as RunsPage;
  }

  async function awayDuring(socket: Socket, work: () => Promise<void>): Promise<void> {
    socket.disconnect();
    await work();
    await connect(socket);
    await pass();
  }

  it('follows the part counts as runs come and finish, and after a reconnect reads what a fresh read counts', async () => {
    const shell = new HeldShell(app);
    const socket = await shell.open(sockets);
    expect(shell.counts).toEqual({ active: 0, 'needs-you': 0, working: 0, done: 0, planned: 0, all: 0 });

    await start();
    await pass();
    expect(shell.counts).toEqual({ active: 1, 'needs-you': 0, working: 1, done: 0, planned: 0, all: 1 });

    await moveTo('done', 'done');
    expect(shell.counts).toEqual({ active: 0, 'needs-you': 0, working: 0, done: 1, planned: 0, all: 1 });

    await awayDuring(socket, () => start('PROJ-931'));
    expect(shell.counts).toEqual((await read('all')).counts);
    expect(shell.counts).toEqual({ active: 1, 'needs-you': 0, working: 1, done: 1, planned: 0, all: 2 });
  });

  it('shows a run that finishes in the held done items with no HTTP read, and after a reconnect GET /overview/done answers the same', async () => {
    const held = new HeldList(app, 'active', '');
    const socket = await open(app, sockets, held);
    await pass();
    expect(held.done).toEqual([]);

    await seedFinished(app.app as never, KEY, { at: '2026-11-21T09:00:00Z', usd: 1.5 });
    await pass();
    expect(held.done.map((item) => item.key)).toEqual([KEY]);
    expect(held.done[0].usd).toBe(1.5);

    await awayDuring(socket, () => seedFinished(app.app as never, 'PROJ-931', { at: '2026-11-21T09:30:00Z' }));
    expect(held.done.map((item) => item.key)).toEqual(['PROJ-931', KEY]);
    expect(held.done).toEqual(await held.readDone());
  });

  it('moves the status stamp on a status change and on a new run, and not on a change that leaves the status', async () => {
    const shell = new HeldShell(app);
    const socket = await shell.open(sockets);

    await start();
    await pass();
    expect(shell.statusStamp).toBe(1);

    await moveTo('running', 'checks');
    expect(shell.statusStamp).toBe(1);
    const run = (await runs().findRun(KEY))!;
    await storeRun(runs(), run);
    await pass();
    expect(shell.statusStamp).toBe(1);

    await moveTo('done', 'done');
    expect(shell.statusStamp).toBe(2);

    await awayDuring(socket, () => start('PROJ-931'));
    expect(shell.active.map((row) => [row.key, row.status])).toEqual(
      (await read('active')).runs.map((row) => [row.key, row.status]),
    );
  });

  it('follows the title of a run after one batch, and after a reconnect reads what a fresh read shows', async () => {
    await start();
    const shell = new HeldShell(app);
    const socket = await shell.open(sockets);

    const retitle = async (title: string): Promise<void> => {
      const run = (await runs().findRun(KEY))!;
      await runs().recordTitle(run, title);
      await storeRun(runs(), run);
    };
    await retitle('First title');
    await pass();
    expect(shell.titles.get(KEY)).toBe('First title');

    await awayDuring(socket, () => retitle('Second title'));
    const fresh = (await read('all')).runs.find((row) => row.key === KEY);
    expect(fresh?.title).toBe('Second title');
    expect(shell.titles.get(KEY)).toBe(fresh?.title);
  });

  describe('a backlog', () => {
    const task = (backlogId: number, runKey: string): BacklogTaskRecord => ({
      key: runKey,
      attachmentsOwner: null,
      backlogId,
      milestoneId: null,
      slug: 'ship',
      title: 'Ship the field',
      description: '',
      repositories: ['demo'],
      covers: [],
      depends: [],
      files: [],
      proof: [],
      attachments: [],
      manual: false,
      fixesMain: null,
      fixesFlaky: null,
      status: 'running',
      runKey,
      runState: 'working',
      note: '',
      runNow: false,
      mergeOk: false,
      merged: {},
      madeBy: 'planner',
      position: 1,
      createdAt: NOW,
    });

    async function labelRun(): Promise<void> {
      const backlogs = app.app.get(BacklogRepository);
      const backlog = await backlogs.saveBacklog({
        name: 'swarmloop',
        owner: 'ada',
        repositories: ['demo'],
        mergeMode: 'ok',
        paused: false,
        createdAt: NOW,
      });
      await backlogs.saveTask(task(backlog.id as number, KEY));
    }

    it('moves its stamp after hub.backlog, and after a reconnect a fresh read shows the run labelled', async () => {
      await start();
      const shell = new HeldShell(app);
      const socket = await shell.open(sockets);

      app.app.get(LiveHub).backlog({ backlog: 'swarmloop' });
      await pass();
      expect(shell.backlogStamps).toEqual({ swarmloop: 1 });

      await awayDuring(socket, async () => labelRun());
      expect((await read('all')).runs.find((row) => row.key === KEY)?.backlog).toEqual({
        name: 'swarmloop',
        milestone: null,
        task: 'ship',
      });
    });

    /** A socket that asks for the Overview of a range and keeps the latest `overview` event: the view the dashboard holds. */
    async function watchOverview(
      range: OverviewRange,
    ): Promise<{ held: () => OverviewView | undefined; sent: () => number }> {
      const socket = await newSocket(app, sockets);
      const received: OverviewView[] = [];
      socket.on('overview', (entry: { part: ViewPart<OverviewView> }) =>
        received.push(applyViewPart(received.at(-1) ?? null, entry.part) as OverviewView),
      );
      await connect(socket);
      await askOverview(socket, { range, tz: 0 });
      return { held: () => received.at(-1), sent: () => received.length };
    }

    it('moves Running now, Where we are and the current bucket through the overview event with no HTTP read, and a socket of another range keeps its own answer', async () => {
      await start();
      const backlogs = app.app.get(BacklogRepository);
      const backlog = await backlogs.saveBacklog({
        name: 'swarmloop',
        owner: 'ada',
        repositories: ['demo'],
        mergeMode: 'ok',
        paused: false,
        createdAt: NOW,
      });
      const milestone = await backlogs.saveMilestone({
        backlogId: backlog.id as number,
        number: 1,
        title: 'Checkout',
        goal: '',
        status: 'active',
        createdAt: NOW,
      });
      await backlogs.saveTask({ ...task(backlog.id as number, KEY), milestoneId: milestone.id ?? null });
      const day = await watchOverview('day');
      const week = await watchOverview('week');
      expect(day.held()).toMatchObject({ range: 'day', running: { runs: [{ key: KEY, usd: 0 }] } });
      expect(day.held()?.milestones[0]).toMatchObject({ merged: 0, running: 1, total: 1 });
      expect(week.held()?.range).toBe('week');

      // The run spends: the step row and the call of the log hold it.
      const run = (await runs().findRun(KEY))!;
      const stat = await app.app
        .get(DataSource)
        .getRepository(StepStatEntity)
        .save({
          runId: run.id,
          step: 'implement',
          attempt: 1,
          model: 'm',
          startedAt: app.clock.iso(),
          finishedAt: app.clock.iso(),
          durationMs: 1000,
          status: 'done',
          usd: 2,
        } as Partial<StepStatEntity>);
      await seedCall(app.app.get(AgentCallRepository), { runKey: KEY, statId: stat.id, usd: 2 });
      await moveTo('running', 'checks');
      expect(day.held()?.running.runs[0].usd).toBe(2);
      expect(day.held()?.period.buckets[0].usd).toBe(2);
      expect(week.held()?.period.usd).toBe(2);

      // A change that leaves the answer as it is sends nothing.
      const sent = [day.sent(), week.sent()];
      await storeRun(runs(), (await runs().findRun(KEY))!);
      await pass();
      expect([day.sent(), week.sent()]).toEqual(sent);

      // The run merges.
      const merging = (await runs().findRun(KEY))!;
      writeRunState(merging, {
        status: 'done',
        currentStep: 'done',
        merge: { merged: { demo: { sha: null, by: null, at: app.clock.iso(), url: null } } },
      });
      // A merge counts at the time the run is done.
      merging.doneAt = app.clock.iso();
      await storeRun(runs(), merging);
      await pass();
      expect(day.held()?.running.runs).toEqual([]);
      expect(day.held()?.milestones[0]).toMatchObject({ merged: 1, running: 0, percent: 100 });
      expect(day.held()?.period.buckets[0]).toMatchObject({ usd: 2, merged: 1 });
      expect(week.held()?.period.merged).toBe(1);
      // The all-time figures are counted again when the run merges.
      expect(day.held()?.facts.firstTry).toEqual({ merged: 1, firstTry: 1, allTimeOneIn: 1 });

      const read = await fetch(`${app.url}/overview?range=day&tz=0`, { headers: app.auth });
      expect(day.held()).toEqual(await read.json());
    });

    it('sends no more overview events to a socket that says it shows none any more', async () => {
      await start();
      const socket = await newSocket(app, sockets);
      const received: OverviewView[] = [];
      socket.on('overview', (entry: { part: ViewPart<OverviewView> }) =>
        received.push(applyViewPart(received.at(-1) ?? null, entry.part) as OverviewView),
      );
      await connect(socket);
      await askOverview(socket, { range: 'day', tz: 0 });
      expect(received).toHaveLength(1);

      await stopOverview(socket);
      await moveTo('running', 'checks');
      await pass();

      expect(received).toHaveLength(1);
    });

    it("carries a planner message to another screen's socket live, for the Planner dot, and keeps it when an event has none", async () => {
      await start();
      const here = new HeldShell(app);
      const elsewhere = new HeldShell(app);
      await here.open(sockets);
      await elsewhere.open(sockets);
      const message: BacklogMessageView = {
        id: 1,
        author: 'planner',
        kind: 'message',
        text: 'Plan is ready',
        proposes: null,
        offers: [],
        createdAt: NOW,
      };

      app.app.get(LiveHub).backlog({ backlog: 'swarmloop', message });
      await pass();
      expect(elsewhere.lastMessageAt).toEqual({ swarmloop: NOW });
      expect(here.lastMessageAt).toEqual({ swarmloop: NOW });

      app.app.get(LiveHub).backlog({ backlog: 'swarmloop' });
      await pass();
      expect(elsewhere.lastMessageAt).toEqual({ swarmloop: NOW });
    });

    it("moves its stamp when a labelled run's shown state changes, and not when a resent row is equal", async () => {
      await start();
      const shell = new HeldShell(app);
      await shell.open(sockets);
      await labelRun();
      await pass();
      expect(shell.backlogStamps).toEqual({ swarmloop: 1 });

      const run = (await runs().findRun(KEY))!;
      await storeRun(runs(), run);
      await pass();
      expect(shell.backlogStamps).toEqual({ swarmloop: 1 });

      await moveTo('running', 'checks');
      expect(shell.backlogStamps).toEqual({ swarmloop: 2 });
    });
  });

  it('shows the pause banner after the gate pauses and after it resumes, and on reconnect as a fresh read does', async () => {
    const shell = new HeldShell(app);
    const socket = await shell.open(sockets);
    const gate = app.app.get(ContainerGate);
    expect(shell.paused).toBe(false);

    gate.pause();
    await pass();
    expect(shell.paused).toBe(true);
    gate.resume();
    await pass();
    expect(shell.paused).toBe(false);

    await awayDuring(socket, async () => gate.pause());
    const health = await fetch(`${app.url}/health`);
    expect(shell.paused).toBe(((await health.json()) as { paused: boolean }).paused);
    expect(shell.paused).toBe(true);
  });

  it('reads the person again after a reconnect, with the photo stored at the latest login', async () => {
    const people = app.app.get(PeopleService);
    await people.seen('ann', 'https://avatars.test/ann.png');
    const account = new HeldAccount(app, (await app.sessionCookie('ann')).cookie);
    const socket = await account.open(sockets);
    await account.read();
    expect(account.me).toMatchObject({ user: 'ann', avatarUrl: 'https://avatars.test/ann.png' });

    await awayDuring(socket, () => people.seen('ann', 'https://avatars.test/ann-2.png'));
    await account.reading;
    expect(account.me).toMatchObject({ user: 'ann', avatarUrl: 'https://avatars.test/ann-2.png' });
  });
});
