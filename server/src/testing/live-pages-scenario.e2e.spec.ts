import 'reflect-metadata';
import type { LiveBacklog } from '../contract/backlog/chat';
import type { ListPart, ViewPart } from '../contract/views/live';
import type { StatsView } from '../contract/views/stats';
import type { OverviewView } from '../contract/views/overview/period';
import { fakeBatchTimer, pass } from './live-clients.spec-helpers';
import {
  buildScenario,
  editTask,
  finishLooseRun,
  finishRun,
  LOOSE_RUN,
  pauseBacklog,
  plannerTurn,
  stepSubtask,
  type Scenario,
} from './live-pages-scenario.spec-helpers';
import { firstLoadsHold } from './first-loads-hold.spec-helpers';
import { EventLog, repeatedItems, repeatedParts, serverStatements } from './live-pages-events.spec-helpers';
import { LivePages } from './live-pages.spec-helpers';
import { firstLoads, fakeHour, hourOfChanges, meterOf, UpdateTimes } from './page-load.spec-helpers';
import { grownHourBytes, printNumbers } from './page-load-print.spec-helpers';
import type { ShownDone, ShownStats } from './shown-views.spec-helpers';
import { createTestApp, type TestApp } from './test-app';

/**
 * Every page open at once, as a person has them: the backlog page, the backlogs list, the Overview, Stats, Done lately,
 * the run list and a watched epic. A planner turn, a person's edit and pause, a subtask's step and finished runs reach
 * each of them in the parts they change, and every page ends as a reload shows it.
 */
describe('every page open at once follows what is written', () => {
  let app: TestApp;
  let scenario: Scenario;
  let pages: LivePages;
  let log: EventLog;

  beforeEach(async () => {
    fakeBatchTimer();
    fakeHour();
    app = await createTestApp({ socket: true });
    pages = new LivePages(app);
    scenario = await buildScenario(app);
  });

  afterEach(async () => {
    jest.useRealTimers();
    for (const socket of pages.sockets.splice(0)) socket.close();
    await app.close();
    jest.restoreAllMocks();
  });

  async function openPages(): Promise<void> {
    await pages.open();
    log = new EventLog(pages.socketsByPage());
  }

  const everyPage = () => Object.keys(pages.socketsByPage());

  /** The write happens, the batch it starts is published and every page has read what it reads on it. */
  async function written<T>(write: () => Promise<T>): Promise<T> {
    const result = await write();
    await pass();
    return result;
  }

  async function expectReloaded(): Promise<void> {
    await pages.settle();
    const { held, shown } = await pages.compare();
    expect(held).toEqual(shown);
  }

  /** What one page received of the backlog's events: the page items, the planner's messages and its turns. */
  function backlogEvents(page: string) {
    const events = log.of(page, 'backlog') as LiveBacklog[];
    return {
      items: events.flatMap((event) => (event.items ? [event.items] : [])),
      messages: events.filter((event) => event.message),
      turns: events.filter((event) => event.turn),
    };
  }

  it('holds in no first load a description, a decision, a subtask line or a brief', async () => {
    await openPages();

    const held = await firstLoadsHold(app);

    expect(Object.keys(held).sort()).toEqual(['active', 'all', 'backlog', 'chat', 'done', 'list'].sort());
    for (const [name, found] of Object.entries(held)) {
      expect({ name, found }).toEqual({ name, found: [] });
    }
  });

  it("sends a planner turn's task and decision, a person's edit and a pause to each page in one event each", async () => {
    await openPages();

    log.clear();
    await written(() => plannerTurn(app, scenario));
    for (const page of everyPage()) {
      const { items, messages, turns } = backlogEvents(page);
      expect(items).toHaveLength(1);
      expect(items[0].tasks.changed.map((task) => task.slug)).toContain('search');
      expect(items[0].decisions.map((decision) => decision.text)).toEqual(['Search comes after the field.']);
      expect(messages).toHaveLength(1);
      expect(turns).toHaveLength(1);
    }

    log.clear();
    pages.answered(await written(() => editTask(app)));
    for (const page of everyPage()) {
      const { items } = backlogEvents(page);
      expect(items).toHaveLength(1);
      expect(items[0].descriptions.map((detail) => detail.slug)).toEqual(['idea']);
    }

    log.clear();
    pages.answered(await written(() => pauseBacklog(app)));
    for (const page of everyPage()) {
      const { items } = backlogEvents(page);
      expect(items).toHaveLength(1);
      expect(items[0].own?.paused).toBe(true);
      expect(items[0].tasks.changed).toEqual([]);
    }

    await expectReloaded();
  });

  /** The `runs` messages a list page got: one for each view it watches at most. Returns the rows of its own view when they changed. */
  function expectOneMessageEachQuery(page: string): unknown {
    const entries = log.of(page, 'runs') as Array<{ query: object; rows?: unknown }>;
    const queries = entries.map((entry) => JSON.stringify(entry.query));
    expect(new Set(queries).size).toBe(queries.length);
    return entries.find((entry) => !('parent' in entry.query))?.rows;
  }

  it("sends a subtask's step change to the epic page and the lists in one event each, and reads no document for it", async () => {
    await openPages();
    const meter = meterOf(app);
    log.clear();

    const statements = await serverStatements(app, meter, () => stepSubtask(app, 'code-review'));

    // The old assertion (none) passed only because the old meter missed statements the runner had cached (measured on
    // 4b56a035 with the cache bypassed: one read): the one read is the epic's flow documents, none for another run.
    expect(statements.filter((source) => /documents/.test(source))).toHaveLength(1);
    expect(log.of('epic', 'flow')).toHaveLength(1);
    for (const page of ['active', 'all']) expect(expectOneMessageEachQuery(page)).toBeDefined();
    expect(log.of('epic', 'runs')).toEqual([]);
    await expectReloaded();
  });

  it('sends a finished run to the run list, Stats and Done lately in one event each', async () => {
    await openPages();
    log.clear();

    await written(() => finishLooseRun(app));

    expect(expectOneMessageEachQuery('all')).toBeDefined();
    expect(expectOneMessageEachQuery('active')).toBeUndefined();
    expect(log.of('stats', 'stats')).toHaveLength(1);
    const done = log.of('done', 'done') as Extract<ListPart<{ key: string }>, { changed: unknown }>[];
    expect(done).toHaveLength(1);
    expect(done[0].changed.map((item) => item.key)).toEqual([LOOSE_RUN]);
    await expectReloaded();
  });

  it('holds in every live Overview, Stats and Done lately message only the parts that changed', async () => {
    await openPages();
    const started = pages.held() as { overview: OverviewView; stats: ShownStats; done: ShownDone };
    log.clear();

    await written(() => plannerTurn(app, scenario));
    pages.answered(await written(() => editTask(app)));
    pages.answered(await written(() => pauseBacklog(app)));
    await written(() => stepSubtask(app, 'code-review'));
    await written(() => finishRun(app, scenario, pass));
    await written(() => finishLooseRun(app));

    const overview = (log.of('overview', 'overview') as { part: ViewPart<OverviewView> }[]).map(({ part }) => part);
    const stats = (log.of('stats', 'stats') as { part: ViewPart<StatsView> }[]).map(({ part }) => part);
    const done = log.of('done', 'done') as ListPart<ShownDone['items'][number]>[];
    expect(overview.length).toBeGreaterThan(0);
    expect(stats.length).toBeGreaterThan(0);
    expect(done.length).toBeGreaterThan(0);
    const asViews = (parts: unknown[]) => parts as ViewPart<Record<string, unknown>>[];
    expect(repeatedParts(started.overview as never, asViews(overview))).toEqual([]);
    expect(repeatedParts(started.stats.stats as never, asViews(stats))).toEqual([]);
    expect(repeatedItems(started.done.items, done)).toEqual([]);
    await expectReloaded();
  });

  it('sends the whole Overview, Stats and Done lately first after a reconnect, and shows what a reload shows', async () => {
    await openPages();
    log.clear();

    await pages.awayDuring(async () => {
      await editTask(app);
      await plannerTurn(app, scenario);
      await stepSubtask(app, 'code-review');
      await finishRun(app, scenario, async () => undefined);
      await finishLooseRun(app);
    });

    const [overview] = log.of('overview', 'overview') as { part: ViewPart<OverviewView> }[];
    const [stats] = log.of('stats', 'stats') as { part: ViewPart<StatsView> }[];
    const [done] = log.of('done', 'done') as ListPart<unknown>[];
    expect(overview.part).toHaveProperty('view');
    expect(stats.part).toHaveProperty('view');
    expect(done).toHaveProperty('items');
    await expectReloaded();
  });

  it('leaves no listener on a socket after a pass has settled', async () => {
    await openPages();
    const socket = pages.sockets[0];
    const before = socket.listeners('disconnect').length;

    await written(() => plannerTurn(app, scenario));
    await written(() => stepSubtask(app, 'code-review'));

    expect(socket.listeners('disconnect')).toHaveLength(before);
  });

  it("holds each page's bytes per fake hour no larger than before and prints the first loads", async () => {
    const meter = meterOf(app);
    const loads = await firstLoads(app, meter, pages.sockets);
    await pages.open();

    const hour = await hourOfChanges(app, scenario, pages, new UpdateTimes(meter));

    printNumbers(loads, hour);
    expect(grownHourBytes(hour)).toEqual([]);
  });
});
