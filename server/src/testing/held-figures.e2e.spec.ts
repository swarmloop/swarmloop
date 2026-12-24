import 'reflect-metadata';
import type { Socket } from 'socket.io-client';
import type { OverviewRange } from '../contract/api';
import type { BacklogFiguresView } from '../contract/backlog/figures';
import type { ViewPart } from '../contract/views/live';
import { applyViewPart } from '../contract/views/live-parts';
import type { StatsView } from '../contract/views/stats';
import { AgentCallRepository } from '../history/agent-calls/agent-call.repository';
import { seedCall } from '../history/agent-calls/agent-call.spec-helpers';
import { repositoryVisit } from '../history/repository.spec-helpers';
import { Reconciler } from '../pipeline/reconciler/reconciler';
import { RunRepository } from '../history/runs/run.repository';
import { VisitRepository } from '../history/visits/visit.repository';
import { buildFigureHistory, FEW } from './figure-history.spec-helpers';
import { askOverview, askStats, connect, fakeBatchTimer, newSocket, pass, watch } from './live-clients.spec-helpers';
import { BACKLOG, DONE_RUN, FAILED_RUN, send, stepSubtask, type Scenario } from './live-pages-scenario.spec-helpers';
import { fakeHour } from './page-load.spec-helpers';
import { moveTo } from './recorded-routes.spec-helpers';
import { RouteReads } from './route-reads.spec-helpers';
import { createTestApp, type TestApp } from './test-app';

/** The viewers' offsets: +1:00 and +5:45, in minutes the viewer's clock is behind UTC. */
const VIEWERS = [-60, -345];
const RANGES: OverviewRange[] = ['day', 'week', '30d', 'all'];
const STATS_DAYS = [0, 7];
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

  /** The first viewer's Overview of every range without its running list, which moves whenever a run does: what a figure moves. */
  const figures = (): string =>
    JSON.stringify(
      RANGES.map((range) => {
        const { running: _running, ...rest } = live.views.get(`/overview?range=${range}&tz=${VIEWERS[0]}`) ?? {};
        return rest;
      }),
    );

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

  /**
   * A visit of the failed task's run that ended at `finishedAt`. Not of the running run: a stored estimate is worked out when a
   * run enters a step, so a boot works out again what a visit alone leaves, and the running list of the app that stands differs.
   */
  async function visitEnded(startedAt: string, finishedAt: string): Promise<void> {
    const run = (await app.app.get(RunRepository).findRun(FAILED_RUN))!;
    // The visit's spend is the calls it links: the call is logged first, as a launch logs it.
    const callIds = [
      await seedCall(app.app.get(AgentCallRepository), { runKey: FAILED_RUN, usd: 0.5, input: 100, output: 10 }),
    ];
    await app.app.get(VisitRepository).finishVisit(run, {
      ...repositoryVisit(),
      step: 'implement',
      usd: 0.5,
      callIds,
      startedAt,
      finishedAt,
      durationMs: Date.parse(finishedAt) - Date.parse(startedAt),
      document: null,
    });
    await changed();
  }

  it('holds the seeded days as a fresh read has them', async () => {
    await expectFresh();
  });

  it('holds them after a visit that ends after midnight', async () => {
    moveTo(app, '2026-12-03T22:50:00.000Z');
    await answerAgain();

    moveTo(app, '2026-12-03T23:00:05.000Z');
    await answerAgain();
    const before = figures();
    await visitEnded('2026-12-03T22:50:00.000Z', new Date(app.clock.now()).toISOString());

    expect(figures()).not.toEqual(before);
    await expectFresh();
  });

  it('holds them after a run is taken back', async () => {
    moveTo(app, '2026-12-03T12:00:00.000Z');
    await answerAgain();
    const before = figures();

    // The merge of a run is taken back from the day it counted in, as a run that is opened again takes it back.
    const runs = app.app.get(RunRepository);
    const merged = (await runs.findRun(DONE_RUN))!;
    await runs.release(merged, { status: 'running', currentStep: merged.currentStep });
    await changed();

    expect(figures()).not.toEqual(before);
    await expectFresh();
  });

  it('holds them after a task moves to another milestone', async () => {
    moveTo(app, '2026-12-03T12:00:00.000Z');
    await answerAgain();

    await send(app, 'PATCH', `/backlogs/${BACKLOG}/items/idea`, { milestone: 2 });
    await changed();

    await expectFresh();
  });

  it('holds them after a run is deleted', async () => {
    moveTo(app, '2026-12-03T12:00:00.000Z');
    await answerAgain();
    const before = figures();

    await send(app, 'DELETE', `/runs/${DONE_RUN}`);
    await changed();

    expect(figures()).not.toEqual(before);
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
    const before = figures();

    await visitEnded('2026-12-03T17:50:00.000Z', '2026-12-03T18:00:00.000Z');

    expect(figures()).not.toEqual(before);
    await expectFresh();
  });
});
