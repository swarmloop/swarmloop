import 'reflect-metadata';
import type { Socket } from 'socket.io-client';
import { fakeBatchTimer, pass } from './live-clients.spec-helpers';
import {
  buildScenario,
  chatMessage,
  editTask,
  finishRun,
  pauseBacklog,
  plannerTurn,
  recordDecision,
  type Scenario,
} from './live-pages-scenario.spec-helpers';
import { LivePages, type PageName } from './live-pages.spec-helpers';
import { fakeHour } from './page-load.spec-helpers';
import { addRecordedHistory, expectRecorded, readRecordedRoutes } from './recorded-routes.spec-helpers';
import { createTestApp, type TestApp } from './test-app';
import { RunWaitLog } from '../history/waits/run-wait.log';
import { RunEtaKeeper } from '../pipeline/run-eta-keeper';

const DECEMBER = Date.UTC(2026, 11, 1);

/** The wait log hears a change of a run, and the keeper works its estimate out from that: both end before a page reads. */
async function settledEstimates(app: TestApp): Promise<void> {
  await app.app.get(RunWaitLog).idle();
  await app.app.get(RunEtaKeeper).idle();
}

/** The parts each page's socket receives while `change` runs, by page, in the order they arrive. */
async function received(
  app: TestApp,
  pages: LivePages,
  change: () => Promise<unknown>,
): Promise<Record<PageName, [string, ...unknown[]][]>> {
  // What opening the pages or the change before started has ended, so none of its markers falls in this window.
  await pages.settle();
  const sockets = pages.socketsByPage();
  const heard = Object.fromEntries(Object.keys(sockets).map((name) => [name, [] as [string, ...unknown[]][]]));
  const listeners = Object.entries(sockets).map(([name, socket]: [string, Socket]) => {
    const listener = (event: string, ...args: unknown[]) => heard[name].push([event, ...args]);
    socket.onAny(listener);
    return () => socket.offAny(listener);
  });
  await change();
  await settledEstimates(app);
  await pass();
  await pages.settle();
  for (const stop of listeners) stop();
  return heard as Record<PageName, [string, ...unknown[]][]>;
}

/**
 * Records, on the code as it is, what people and the dashboard rely on: the answer of every route the pages read and the
 * live parts the socket sends for each change. A golden under golden/routes/ holds each; they are written by running this
 * spec with UPDATE_GOLDEN=1 and compared otherwise.
 */
describe('the recorded routes and live updates', () => {
  let app: TestApp;
  let scenario: Scenario;
  let pages: LivePages;
  let callsOf: Record<string, number[]>;

  beforeEach(async () => {
    fakeBatchTimer();
    fakeHour();
    app = await createTestApp({ socket: true });
    pages = new LivePages(app);
    scenario = await buildScenario(app);
    callsOf = await addRecordedHistory(app);
    await settledEstimates(app);
  });

  afterEach(async () => {
    jest.useRealTimers();
    for (const socket of pages.sockets.splice(0)) socket.close();
    await app.close();
    jest.restoreAllMocks();
  });

  it('answers every route the pages read as the golden files record it', async () => {
    app.clock.advance(DECEMBER - app.clock.now());

    const answers = await readRecordedRoutes(app, callsOf);

    expect(Object.keys(answers).length).toBeGreaterThan(20);
    for (const [name, answer] of Object.entries(answers)) expectRecorded(`route.${name}`, answer);
  });

  it('sends the live parts of each change as the golden files record them', async () => {
    await pages.open();
    const changes: [string, () => Promise<unknown>][] = [
      ['task-edit', () => editTask(app)],
      ['pause', () => pauseBacklog(app)],
      ['decision', () => recordDecision(app)],
      ['chat-message', () => chatMessage(app)],
      ['planner-turn', () => plannerTurn(app, scenario)],
      ['run-done', () => finishRun(app, scenario)],
    ];

    for (const [name, change] of changes) {
      const heard = await received(app, pages, change);
      await pass();
      expectRecorded(`live.${name}`, heard);
    }
  });
});
