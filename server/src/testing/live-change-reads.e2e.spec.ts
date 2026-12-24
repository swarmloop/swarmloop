import 'reflect-metadata';
import type { Socket } from 'socket.io-client';
import { repositoryVisit } from '../history/repository.spec-helpers';
import { VisitRepository } from '../history/visits/visit.repository';
import { RunRepository } from '../history/runs/run.repository';
import { buildFigureHistory, FEW, MANY, type FigureHistory } from './figure-history.spec-helpers';
import { askOverview, connect, fakeBatchTimer, HeldRunPage, newSocket, pass, watch } from './live-clients.spec-helpers';
import { serverMeasure } from './live-pages-events.spec-helpers';
import { BACKLOG, RUNNING_RUN } from './live-pages-scenario.spec-helpers';
import { fakeHour, meterOf } from './page-load.spec-helpers';
import { RouteReads } from './route-reads.spec-helpers';
import { createTestApp } from './test-app';

const TZ = -60;

/**
 * What the server's database does for one change of a run's figures while the Overview on All, a backlog page with its
 * figures and a run page are open, on a backlog of the given size.
 */
async function changeCost(size: FigureHistory): Promise<{ statements: number; rows: number }> {
  fakeBatchTimer();
  fakeHour();
  const sockets: Socket[] = [];
  const app = await createTestApp({ socket: true });
  try {
    await buildFigureHistory(app, size);
    const meter = meterOf(app);

    const overview = await newSocket(app, sockets);
    await connect(overview);
    await askOverview(overview, { range: 'all', tz: TZ });

    const backlogPage = await newSocket(app, sockets);
    await connect(backlogPage);
    const reads = new RouteReads(app);
    await reads.json(`/backlogs/${BACKLOG}?milestone=all`);
    await reads.json(`/backlogs/${BACKLOG}/messages`);
    await watch(backlogPage, 'figures', { tz: TZ });

    await new HeldRunPage(app, RUNNING_RUN).open(sockets);
    await pass();
    await app.settled();

    const run = (await app.app.get(RunRepository).findRun(RUNNING_RUN))!;
    const at = new Date(app.clock.now()).toISOString();
    const { statements, rows } = await serverMeasure(app, meter, async () => {
      await app.app.get(VisitRepository).finishVisit(run, {
        ...repositoryVisit(),
        step: 'implement',
        usd: 0.5,
        startedAt: at,
        finishedAt: at,
        document: null,
      });
    });
    return { statements, rows };
  } finally {
    for (const socket of sockets) socket.close();
    jest.useRealTimers();
    await app.close();
    jest.restoreAllMocks();
  }
}

describe('one change of a run costs what it touches', () => {
  it('reads the same statements and rows with 20 tasks and 10 days of figures as with 400 tasks and 100 days', async () => {
    const few = await changeCost(FEW);
    const many = await changeCost(MANY);

    expect(few.statements).toBeGreaterThan(0);
    expect(few.rows).toBeGreaterThan(0);
    expect(many).toEqual(few);
  });
});
