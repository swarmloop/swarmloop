import 'reflect-metadata';
import type { Socket } from 'socket.io-client';
import type { OverviewRange } from '../contract/api';
import type { BacklogFiguresView } from '../contract/backlog/figures';
import type { ViewPart } from '../contract/views/live';
import { applyViewPart } from '../contract/views/live-parts';
import type { StatsView } from '../contract/views/stats';
import { repositoryVisit } from '../history/repository.spec-helpers';
import { Reconciler } from '../pipeline/reconciler/reconciler';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import { VisitRepository } from '../history/visits/visit.repository';
import { buildFigureHistory, FEW } from './figure-history.spec-helpers';
import { askOverview, askStats, connect, fakeBatchTimer, newSocket, pass, watch } from './live-clients.spec-helpers';
import { BACKLOG, FAILED_RUN, RUNNING_RUN, stepSubtask, type Scenario } from './live-pages-scenario.spec-helpers';
import { fakeHour } from './page-load.spec-helpers';
import { RouteReads } from './route-reads.spec-helpers';
import { createTestApp, type TestApp } from './test-app';

/** The viewers' offsets: +1:00 and +5:45, in minutes the viewer's clock is behind UTC. */
const VIEWERS = [-60, -345];
const RANGES: OverviewRange[] = ['day', 'week', '30d', 'all'];
const STATS_DAYS = [0, 7];
const DELETED_RUN = 'PROJ-801';
/** The steps a run change moves the subtask through, so each one is a change the open watches answer. */
const STEPS = ['checks', 'code-review', 'research', 'plan'];

type Held = Record<string, unknown>;

/** The live views of one or more viewers: one socket for each query, each keeping its view with the parts it receives. */
class LiveViews {
  /** What the watches hold, by the route each equals. */
  readonly views = new Map<string, Held>();
  readonly sockets: Socket[] = [];

  constructor(private readonly app: TestApp) {}

  private keep(path: string, part: ViewPart<Held>): void {
    this.views.set(path, applyViewPart(this.views.get(path) ?? null, part) ?? (this.views.get(path) as Held));
  }

  async open(tz: number): Promise<void> {
    for (const range of RANGES) {
      const path = `/overview?range=${range}&tz=${tz}`;
      const socket = await this.socket();
      socket.on('overview', (entry: { range: OverviewRange; part: ViewPart<Held> }) => {
        if (entry.range === range) this.keep(path, entry.part);
      });
      await askOverview(socket, { range, tz });
    }
    const figures = await this.socket();
    figures.on('figures', (entry: { tz: number; part: ViewPart<BacklogFiguresView> }) => {
      if (entry.tz === tz) this.keep(`/backlog-figures?tz=${tz}`, entry.part as unknown as ViewPart<Held>);
    });
    await watch(figures, 'figures', { tz });
    for (const days of STATS_DAYS) {
      const socket = await this.socket();
      socket.on('stats', (entry: { days: number; part?: ViewPart<StatsView> }) => {
        if (entry.days === days && entry.part) this.keep(`/stats?days=${days}&tz=${tz}`, entry.part as never);
      });
      await askStats(socket, { days, tz });
    }
  }

  close(): void {
    for (const socket of this.sockets.splice(0)) socket.close();
  }

  private async socket(): Promise<Socket> {
    const socket = await newSocket(this.app, this.sockets);
    await connect(socket);
    return socket;
  }
}

function moveTo(app: TestApp, iso: string): void {
  app.clock.advance(Date.parse(iso) - app.clock.now());
}

describe('the live figures equal those of a server just started on the same database', () => {
  let app: TestApp;
  let scenario: Scenario;
  let live: LiveViews;
  let step = 0;

  beforeEach(async () => {
    fakeBatchTimer();
    fakeHour();
    app = await createTestApp({ socket: true });
    scenario = await buildFigureHistory(app, FEW);
    live = new LiveViews(app);
    for (const tz of VIEWERS) await live.open(tz);
    step = 0;
  });

  afterEach(async () => {
    live.close();
    jest.useRealTimers();
    await app.close();
    jest.restoreAllMocks();
  });

  /** A change of a run: every open watch answers again at the Clock's time, and the days it ended are held. */
  async function answerAgain(): Promise<void> {
    await stepSubtask(app, STEPS[step % STEPS.length]);
    step += 1;
    await changed();
  }

  async function changed(): Promise<void> {
    await pass();
    await app.settled();
  }

  /** Everything the open watches hold now: a write that changes a figure changes it. */
  const everything = (): string => JSON.stringify([...live.views]);

  /** The live views against those of the app started again on the same database at the same instant. */
  async function expectFresh(): Promise<void> {
    const held = new Map(live.views);
    const instant = app.clock.now();
    live.close();
    // The runs the scenario holds are held by fake claims: the startup pass would settle them as the runs of a dead process.
    jest.spyOn(Reconciler.prototype, 'start').mockResolvedValue(undefined);
    app = await app.restart();
    app.clock.advance(instant - app.clock.now());
    jest.spyOn(app.pipeline, 'claimed').mockImplementation((key) => scenario.held.has(key));
    await app.settled();
    const reads = new RouteReads(app);
    expect([...held.keys()]).toHaveLength(VIEWERS.length * (RANGES.length + 1 + STATS_DAYS.length));
    for (const [path, view] of held) expect({ path, view }).toEqual({ path, view: await reads.json(path) });
  }

  async function send(method: string, path: string, body?: unknown): Promise<void> {
    const response = await fetch(`${app.url}${path}`, {
      method,
      headers: { ...app.auth, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}: ${await response.text()}`);
  }

  /** A visit of the running task's run that ended at `finishedAt`. */
  async function visitEnded(startedAt: string, finishedAt: string): Promise<void> {
    const run = (await app.app.get(RunRepository).findRun(RUNNING_RUN))!;
    await app.app
      .get(VisitRepository)
      .finishVisit(run, { ...repositoryVisit(), step: 'implement', usd: 0.5, startedAt, finishedAt, document: null });
    await changed();
  }

  it('holds the seeded days as a fresh read has them', async () => {
    await expectFresh();
  });

  it('holds them after a visit that ends after midnight', async () => {
    moveTo(app, '2026-12-03T22:50:00.000Z');
    await answerAgain();
    const before = everything();

    moveTo(app, '2026-12-03T23:00:05.000Z');
    await visitEnded('2026-12-03T22:50:00.000Z', new Date(app.clock.now()).toISOString());

    expect(everything()).not.toEqual(before);
    await expectFresh();
  });

  it('holds them after a run is taken back', async () => {
    moveTo(app, '2026-12-03T12:00:00.000Z');
    await answerAgain();
    const before = everything();

    // A run resumes with the plan its requirements hold, as one that planned before it failed does.
    const failed = (await app.app.get(RunRepository).findRun(FAILED_RUN))!;
    await app.app
      .get(DocumentRepository)
      .putDocument(
        failed,
        'requirements',
        JSON.stringify({ prompt: 'x', plan: { items: ['x'], decision: 'approve' } }),
      );
    await send('POST', `/runs/${FAILED_RUN}/resume`, {});
    await changed();

    expect(everything()).not.toEqual(before);
    await expectFresh();
  });

  it('holds them after a task moves to another milestone', async () => {
    moveTo(app, '2026-12-03T12:00:00.000Z');
    await answerAgain();

    await send('PATCH', `/backlogs/${BACKLOG}/items/idea`, { milestone: 2 });
    await changed();

    await expectFresh();
  });

  it('holds them after a run is deleted', async () => {
    moveTo(app, '2026-12-03T12:00:00.000Z');
    await answerAgain();
    const before = everything();

    await send('DELETE', `/runs/${DELETED_RUN}`);
    await changed();

    expect(everything()).not.toEqual(before);
    await expectFresh();
  });

  it('holds them once midnight has passed', async () => {
    moveTo(app, '2026-12-03T22:50:00.000Z');
    await answerAgain();

    moveTo(app, '2026-12-03T23:00:00.000Z');
    await answerAgain();

    await expectFresh();
  });

  it('holds them for two viewers whose midnights are hours apart', async () => {
    moveTo(app, '2026-12-03T20:00:00.000Z');
    await answerAgain();
    const before = everything();

    await visitEnded('2026-12-03T17:50:00.000Z', '2026-12-03T18:00:00.000Z');

    expect(everything()).not.toEqual(before);
    await expectFresh();
  });
});
