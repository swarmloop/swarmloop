import 'reflect-metadata';
import type { Socket } from 'socket.io-client';
import type { FlowView } from '../contract/api';
import type { LiveFlow, LiveLog } from '../contract/views/live';
import { LiveHub } from '../live/live.hub';
import { fakeBatchTimer, pass } from './live-clients.spec-helpers';
import {
  buildScenario,
  chatMessage,
  editTask,
  EPIC,
  finishRun,
  pauseBacklog,
  plannerTurn,
  recordDecision,
  stepSubtask,
  type Scenario,
} from './live-pages-scenario.spec-helpers';
import { LivePages, type ChangeName } from './live-pages.spec-helpers';
import { fakeHour, firstLoads, hourOfChanges, meterOf, UpdateTimes } from './page-load.spec-helpers';
import { printNumbers } from './page-load-print.spec-helpers';
import { createTestApp, type TestApp } from './test-app';

/**
 * What each page shows live is what a reload of the page shows. This records it on the code as it is: a backlog with
 * its tasks, decisions, an epic and a chat, finished, running and failed runs, and every page open on its own socket.
 */
describe('every open page shows what a reload shows', () => {
  let app: TestApp;
  let scenario: Scenario;
  let pages: LivePages;
  const sockets: Socket[] = [];

  beforeEach(async () => {
    fakeBatchTimer();
    fakeHour();
    app = await createTestApp({ socket: true });
    pages = new LivePages(app);
  });

  afterEach(async () => {
    jest.useRealTimers();
    for (const socket of [...sockets.splice(0), ...pages.sockets.splice(0)]) socket.close();
    await app.close();
    jest.restoreAllMocks();
  });

  async function openPages(): Promise<void> {
    scenario = await buildScenario(app);
    await pages.open();
  }

  /** After the changes and the batch they start, every page holds what a reload of the page shows. */
  async function expectReloaded(...changes: ChangeName[]): Promise<void> {
    await pages.settle();
    const { held, shown } = await pages.compare(...changes);
    expect(held).toEqual(shown);
  }

  it('hold what a reload shows before anything changes', async () => {
    await openPages();

    await expectReloaded();
  });

  it("show a person's task edit as a reload does", async () => {
    await openPages();

    pages.answered(await editTask(app));

    await expectReloaded('task edit');
  });

  it("show a person's pause as a reload does", async () => {
    await openPages();

    pages.answered(await pauseBacklog(app));

    await expectReloaded('pause');
  });

  it("show a person's decision as a reload does", async () => {
    await openPages();

    pages.answered(await recordDecision(app));

    await expectReloaded('decision');
  });

  it("show a person's chat message as a reload does", async () => {
    await openPages();

    pages.answered(await chatMessage(app));

    await expectReloaded('chat message');
  });

  it('show a planner turn that writes a task and a decision as a reload does', async () => {
    await openPages();

    await plannerTurn(app, scenario);

    await expectReloaded('planner turn');
  });

  it("show a subtask's step change as a reload does", async () => {
    await openPages();

    await stepSubtask(app, 'code-review');

    await expectReloaded('subtask step');
  });

  it('show a run that finishes done as a reload does', async () => {
    await openPages();

    await finishRun(app, scenario);

    await expectReloaded('run done');
  });

  it('show after a reconnect what a reload shows, for what changed while they were away', async () => {
    await openPages();

    await pages.awayDuring(async () => {
      await editTask(app);
      await plannerTurn(app, scenario);
      await stepSubtask(app, 'code-review');
      await finishRun(app, scenario, async () => undefined);
    });

    await expectReloaded('reconnect');
  });

  it("hold in the watched epic's messages only the parts that are new", async () => {
    await openPages();
    const flows: LiveFlow[] = [];
    const logs: LiveLog[] = [];
    const socket = pages.epic.watching;
    socket.on('flow', (part: LiveFlow) => flows.push(part));
    socket.on('log', (entry: LiveLog) => logs.push(entry));
    const before = pages.epic.flowPage.flow as FlowView;

    await stepSubtask(app, 'code-review');
    await pass();

    expect(flows).toHaveLength(1);
    const [part] = flows;
    expect(part).toHaveProperty('changed');
    const { changed, removed } = part as Extract<LiveFlow, { changed: unknown }>;
    expect(removed).toEqual([]);
    expect(Object.keys(changed).length).toBeGreaterThan(0);
    for (const [name, value] of Object.entries(changed)) {
      expect(value).not.toEqual(before[name as keyof FlowView]);
    }

    const hub = app.app.get(LiveHub);
    hub.log({ key: EPIC, step: 'implement', at: 0, text: 'one\n' });
    await pass();
    hub.log({ key: EPIC, step: 'implement', at: 4, text: 'two\n' });
    await pass();
    expect(logs.map((entry) => ('text' in entry ? [entry.at, entry.text] : null))).toEqual([
      [0, 'one\n'],
      [4, 'two\n'],
    ]);
  });

  it('prints the first loads, the bytes of one fake hour and the time of each live update', async () => {
    scenario = await buildScenario(app);
    const meter = meterOf(app);
    const loads = await firstLoads(app, meter, sockets);
    await pages.open();
    const times = new UpdateTimes(meter);

    const hour = await hourOfChanges(app, scenario, pages, times);

    printNumbers(loads, hour);
    for (const load of Object.values(loads)) expect(load.bytes).toBeGreaterThan(0);
    for (const bytes of Object.values(hour.bytes)) expect(bytes).toBeGreaterThan(0);
    expect(Number.isFinite(hour.block.longestMs)).toBe(true);
    expect(Number.isFinite(hour.block.totalMs)).toBe(true);
    expect(Number.isFinite(hour.block.stalls)).toBe(true);
    expect(new Set(hour.updates.map((update) => update.name)).size).toBe(7);
    await expectReloaded(
      'task edit',
      'pause',
      'decision',
      'chat message',
      'planner turn',
      'subtask step',
      'run done',
      'after a minute',
    );
  });
});
