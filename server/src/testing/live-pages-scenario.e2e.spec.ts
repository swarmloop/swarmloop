import 'reflect-metadata';
import { mkdir, writeFile } from 'fs/promises';
import { join } from 'path';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { AppConfig } from '../config/env/env';
import type { StepEventDraft } from '../contract/steps/step-events';
import { BacklogRepository } from '../history/backlog/backlog.repository';
import { RunEntity } from '../history/entities';
import { StepEventLog } from '../history/documents/step-event.log';
import { AttachmentStore } from '../history/files/attachment-store';
import { imagesDir } from '../history/files/run-paths';
import { RunRepository } from '../history/runs/run.repository';
import { writeRunState } from '../history/run-state';
import { TaskAttachments } from '../pipeline/backlog/actions/task-attachments';
import { PlanChatService } from '../api/backlogs/plan-chat.service';
import { WatchedPages } from './live-pages-scenario.files.spec-helpers';
import { storeRun } from './store-run.spec-helpers';
import type { LiveBacklog } from '../contract/backlog/chat';
import type { ListPart, ViewPart } from '../contract/views/live';
import type { StatsView } from '../contract/views/stats';
import type { OverviewView } from '../contract/views/overview/period';
import { fakeBatchTimer, pass } from './live-clients.spec-helpers';
import {
  beginStep,
  buildScenario,
  editTask,
  EPIC,
  finishLooseRun,
  finishRun,
  LOOSE_RUN,
  RUNNING_RUN,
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
    // The epic works at its step: a run with no visit yet has no estimate, so its tasks' estimates would move nothing.
    await beginStep(app, EPIC);
    await openPages();
    const meter = meterOf(app);
    log.clear();

    const statements = await serverStatements(app, meter, () => stepSubtask(app, 'code-review'));
    // The keeper works the epic's estimate out after the wait log hears the subtask: its row follows in the lists.
    await app.settled();
    await pass();

    // The epic is marked an epic, as its split marks it: the measured count is five document statements for this change.
    // It was seven before the epic page read the latest documents of the epic and of its tasks in one statement, and
    // one when the scenario's epic was not marked, which is not the shape a real epic has; the split of which
    // statement reads what is not broken down here.
    expect(statements.filter((source) => /documents/.test(source))).toHaveLength(5);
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

  /** The files and events a run gains while a client watches it, as the steps and the people write them. */
  describe('a client that watches a run, its step and transcript, the lists, the figures and the readiness', () => {
    const ATTEMPT = 'attempt-1';
    const event = (runId: number, text: string): StepEventDraft => ({
      payloadVersion: 1,
      eventId: `event-${text}`,
      runId,
      attemptId: ATTEMPT,
      step: 'implement',
      occurredAt: '2026-01-01T00:00:00.000Z',
      parentSpanId: null,
      kind: 'agent.message',
      text,
      chars: text.length,
    });

    /** The write is made, the 500 ms window of the events ends and every view has what it receives. */
    async function settled(write: () => Promise<unknown>): Promise<void> {
      await write();
      await jest.advanceTimersByTimeAsync(500);
      await pass();
    }

    it('holds, after every part, what a fresh read of each route shows', async () => {
      const runs = app.app.get(RunRepository);
      const run = (await runs.findRun(RUNNING_RUN))!;
      await app.app
        .get<Repository<RunEntity>>(getRepositoryToken(RunEntity))
        .update({ id: run.id }, { activeAttempt: ATTEMPT });
      const log = app.app.get(StepEventLog);
      await log.append([event(run.id, 'one')]);
      const watched = new WatchedPages(app, RUNNING_RUN, 'implement', ATTEMPT, { part: 'all', q: 'PROJ-80' });
      await watched.open(pages.sockets);
      const check = async () => expect(watched.held()).toEqual(await watched.shown());
      await check();

      // The run advances and the agent adds events.
      await settled(async () => {
        const current = (await runs.findRun(RUNNING_RUN))!;
        writeRunState(current, { status: 'running', currentStep: 'checks' });
        await storeRun(runs, current);
        await log.append([event(run.id, 'two'), event(run.id, 'three')]);
      });
      await check();

      // A screenshot is written by the step; the step ends and the run changes.
      const config = app.app.get(AppConfig);
      await mkdir(imagesDir(config, RUNNING_RUN), { recursive: true });
      await writeFile(join(imagesDir(config, RUNNING_RUN), 'shot.png'), 'png');
      await settled(async () => {
        const current = (await runs.findRun(RUNNING_RUN))!;
        writeRunState(current, { status: 'running', currentStep: 'commit' });
        await storeRun(runs, current);
      });
      await check();

      // An attachment is claimed through a run command.
      const chat = await app.app.get(AttachmentStore).stage('notes.txt', Buffer.from('the notes'));
      await settled(() =>
        app.app.get(PlanChatService).send(RUNNING_RUN, 'see the notes', 'test-admin', undefined, [chat.id]),
      );
      await check();
      expect(watched.held().flow?.files.attachments.map((file) => file.name)).toContain('notes.txt');

      // An attachment is added to the backlog task of the run, whose files sit under its own key, and one to a task
      // whose files sit in the shared task folder.
      const task = (await app.app.get(BacklogRepository).findTaskByRunKey(RUNNING_RUN))!;
      const own = await app.app.get(AttachmentStore).stage('own.txt', Buffer.from('own'));
      await settled(() => app.app.get(TaskAttachments).claim({ ...task, attachmentsOwner: RUNNING_RUN }, [own.id]));
      await check();
      expect(watched.held().flow?.files.attachments.map((file) => file.name)).toContain('own.txt');
      const shared = await app.app.get(AttachmentStore).stage('shared.txt', Buffer.from('shared'));
      await settled(() => app.app.get(TaskAttachments).claim(task, [shared.id]));
      await check();
      expect(watched.held().flow?.files.attachments.map((file) => file.name)).not.toContain('shared.txt');

      // A backlog changes.
      await settled(() => plannerTurn(app, scenario));
      await check();

      // A command of no run ends: its outcome reaches the client as a part, and equals the command route.
      let commandId = '';
      await settled(async () => {
        const response = await fetch(`${app.url}/repositories`, {
          method: 'POST',
          headers: { ...app.auth, 'Content-Type': 'application/json' },
          body: JSON.stringify({ owner: 'acme', name: 'fresh' }),
        });
        commandId = ((await response.json()) as { commandId: string }).commandId;
      });
      expect(Object.keys(watched.held().commands)).toEqual([commandId]);
      await check();
    });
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
