import 'reflect-metadata';
import type { Socket } from 'socket.io-client';
import { DataSource } from 'typeorm';
import { meterDatabase } from '../api/database-meter.spec-helpers';
import { ERROR_CODES } from '../contract/reasons/error-codes';
import { BacklogRepository } from '../history/backlog/backlog.repository';
import type { BacklogTaskInput } from '../history/backlog/task-rows';
import { PlanChatStore } from '../history/backlog/plan-chat.store';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import { markEpic, writeRunState } from '../history/run-state';
import { BacklogScheduler } from '../pipeline/backlog/scheduling/scheduler';
import { DiskGuard } from '../pipeline/housekeeping/disk-guard';
import { Reconciler } from '../pipeline/reconciler/reconciler';
import { ReadinessService } from '../readiness/readiness.service';
import { ReadinessWatch } from '../readiness/watch';
import {
  askOverview,
  connect,
  fakeBatchTimer,
  HeldList,
  HeldRunPage,
  newSocket,
  open,
  pass,
  watch,
} from './live-clients.spec-helpers';
import { fakeHour } from './page-load.spec-helpers';
import { storeRun } from './store-run.spec-helpers';
import { createTestApp, type TestApp } from './test-app';

const TZ = 60;
const MINUTES_30 = 30 * 60_000;
/** The period of the readiness timer: each step of fake time of this length fires it exactly once. */
const TIMER_PERIOD_MS = 60_000;
/** Steps of fake time in each half hour: two periods, longer than any 60 to 80 s timer of the server. */
const TIMER_STEPS = 2;
const FREE_BYTES = 200 * 1024 ** 3;
/** The run that waits for a person: the page the run watch opens, and the chat the events pass reads on every pass. */
const WAITING = 'QUIET-3';
const EPIC = 'QUIET-6';
const OWNER = 'test-admin';

/** A heard message: its name, and what came with it. */
interface Heard {
  event: string;
  message: unknown;
}

function taskInput(
  backlogId: number,
  milestoneId: number,
  slug: string,
  key: string,
  at: string,
  extra: Partial<BacklogTaskInput> = {},
): BacklogTaskInput {
  return {
    key,
    backlogId,
    milestoneId,
    slug,
    title: `Task ${slug}`,
    description: `Change ${slug}.`,
    repositories: ['demo'],
    covers: [],
    depends: [],
    files: [`src/${slug}.ts`],
    proof: ['npm test'],
    attachments: [],
    manual: false,
    fixesMain: null,
    tunesChecks: null,
    status: 'pending',
    runKey: null,
    note: '',
    runNow: false,
    mergeOk: false,
    merged: {},
    madeBy: 'person',
    position: 1,
    createdAt: at,
    ...extra,
  };
}

describe('a quiet server', () => {
  let app: TestApp;
  const sockets: Socket[] = [];
  const heard: Heard[] = [];
  let rebuilt = (): Promise<void> => Promise.resolve();

  /** The run is stored in `state`, as the flow leaves it. */
  async function leave(key: string, state: Parameters<typeof writeRunState>[1]): Promise<void> {
    const runs = app.app.get(RunRepository);
    const run = (await runs.findRun(key))!;
    writeRunState(run, state);
    await storeRun(runs, run);
  }

  /** A task of the milestone that has started, so the backlog events pass looks at its run. */
  const started = (backlogId: number, milestoneId: number, slug: string, key: string) =>
    taskInput(backlogId, milestoneId, slug, key, app.clock.iso(), { status: 'running', runKey: key });

  /** An epic whose parts wait, and a parent that rests while they do. */
  async function buildEpic(): Promise<void> {
    const runs = app.app.get(RunRepository);
    const documents = app.app.get(DocumentRepository);
    const parent = (await runs.findRun(EPIC))!;
    markEpic(parent, app.clock.iso());
    await storeRun(runs, parent);
    await documents.putDocument(
      parent,
      'requirements',
      JSON.stringify({ prompt: 'x', plan: { items: ['x'], decision: 'approve' } }),
    );
    const part = (id: string, depends: string[]) => ({
      id,
      title: `Part ${id}`,
      description: '',
      depends,
      files: [],
      proof: '',
      status: 'waiting',
    });
    await documents.putDocument(parent, 'subtasks', JSON.stringify([part('a', []), part('b', ['a'])]));
    await runs.openSubtask(`${EPIC}-a`, parent.id, 'a');
    await runs.openSubtask(`${EPIC}-b`, parent.id, 'b');
    await leave(EPIC, {
      status: 'waiting',
      currentStep: 'implement',
      reason: { code: ERROR_CODES.SUBTASK_WAITING, message: 'waiting for its parts' },
    });
    const stored = (await runs.findRun(EPIC))!;
    await runs.recordSubtaskFingerprint(stored, await runs.subtaskFingerprint(stored));
  }

  /** A backlog with done tasks, a run that waits for a person, tasks that wait on it and an epic whose parts wait. */
  async function buildScenario(): Promise<void> {
    const at = app.clock.iso();
    const backlogs = app.app.get(BacklogRepository);
    const backlog = await backlogs.saveBacklog({
      name: 'quiet',
      owner: OWNER,
      repositories: ['demo'],
      mergeMode: 'ok',
      paused: false,
      createdAt: at,
    });
    const id = backlog.id as number;
    const milestone = (number: number, status: 'accepted' | 'active') =>
      backlogs.saveMilestone({
        backlogId: id,
        number,
        title: `Milestone ${number}`,
        goal: 'Stay quiet.',
        status,
        createdAt: at,
      });
    const accepted = (await milestone(1, 'accepted')).id as number;
    const active = (await milestone(2, 'active')).id as number;
    const merged = (slug: string, key: string) =>
      taskInput(id, accepted, slug, key, at, { status: 'merged', runKey: key });
    await backlogs.saveTask(merged('shipped-a', 'QUIET-1'));
    await backlogs.saveTask(merged('shipped-b', 'QUIET-2'));
    await backlogs.saveTask(started(id, active, 'waiting-for-you', WAITING));
    for (const [slug, key] of [
      ['after-a', 'QUIET-4'],
      ['after-b', 'QUIET-5'],
    ]) {
      await backlogs.saveTask(taskInput(id, active, slug, key, at, { depends: ['waiting-for-you'] }));
    }
    await backlogs.saveTask(started(id, active, 'epic', EPIC));
    const done = {
      status: 'done',
      currentStep: 'done',
      doneAt: at,
      merge: { merged: { demo: { sha: 'abc', by: 'person', at, url: 'https://host.example/merge' } } },
    };
    await leave('QUIET-1', done);
    await leave('QUIET-2', done);
    await leave(WAITING, {
      status: 'waiting',
      currentStep: 'implement',
      reason: { code: 'LOOP_LIMIT', message: 'checks ran 3 times (MAX_RETURNS); Resume starts another round' },
    });
    const chat = app.app.get(PlanChatStore);
    await chat.appendEntry(WAITING, {
      key: 'message-a',
      role: 'person',
      author: OWNER,
      text: 'Please go on.',
      at,
      state: 'taken',
    });
    await chat.appendEntry(WAITING, { key: 'message-b', role: 'planner', text: 'I will go on.', at, state: 'taken' });
    await buildEpic();
  }

  /** Each call to `rebuilt` returns the promise of the next readiness rebuild's end; the rebuild itself runs as it does. */
  function watchRebuilds(): void {
    const original: ReadinessWatch['rebuilt'] = Reflect.get(ReadinessWatch.prototype, 'rebuilt');
    rebuilt = () => {
      let end = (): void => undefined;
      const ended = new Promise<void>((resolve) => (end = resolve));
      jest.spyOn(ReadinessWatch.prototype, 'rebuilt').mockImplementationOnce(function (
        this: ReadinessWatch,
        before,
        after,
      ) {
        original.call(this, before, after);
        end();
      });
      return ended;
    };
  }

  /** One page of each kind is open, and every message they get is heard. */
  async function openPages(): Promise<void> {
    const held = new HeldList(app, 'all', '');
    const list = await open(app, sockets, held);
    const page = await new HeldRunPage(app, WAITING).open(sockets);
    const overview = await newSocket(app, sockets);
    await connect(overview);
    for (const socket of [list, page, overview]) {
      socket.onAny((event: string, message: unknown) => {
        if (event !== 'delivered') heard.push({ event, message });
      });
    }
    await askOverview(overview, { range: 'all', tz: TZ });
    await watch(overview, 'figures', { tz: TZ });
    await watch(overview, 'readiness', {});
  }

  beforeEach(async () => {
    fakeBatchTimer();
    fakeHour();
    app = await createTestApp({ socket: true });
    app.app.get(DiskGuard).useFreeBytes(() => Promise.resolve(FREE_BYTES));
    watchRebuilds();
    await buildScenario();
    await app.settled();
  });

  afterEach(async () => {
    jest.useRealTimers();
    for (const socket of sockets.splice(0)) socket.close();
    heard.length = 0;
    await app.close();
    jest.restoreAllMocks();
  });

  /** The passes of the server that look outside, and the rebuild of readiness a stale cache starts. */
  async function lookOutside(): Promise<void> {
    // The 60 s timer of a watched page rebuilds once in each step, and each rebuild ends before the next step and before the clock moves.
    for (let step = 0; step < TIMER_STEPS; step += 1) {
      const byTimer = rebuilt();
      await jest.advanceTimersByTimeAsync(TIMER_PERIOD_MS);
      await byTimer;
    }
    app.clock.advance(MINUTES_30);
    await app.app.get(BacklogScheduler).tick();
    await app.app.get(Reconciler).reconcileAll();
    // The cache is stale now, so this report starts a rebuild; the spec waits for that one.
    const ended = rebuilt();
    await app.app.get(ReadinessService).report();
    await ended;
    await app.settled();
    await pass();
  }

  it('writes no row and sends no message in an hour in which nothing happens', async () => {
    await app.app.get(BacklogScheduler).tick();
    await app.app.get(Reconciler).reconcileAll();
    await app.app.get(ReadinessService).report();
    await app.settled();
    await pass();
    await openPages();
    await pass();
    heard.length = 0;

    const hour = await meterDatabase(app.app.get(DataSource)).measure(async () => {
      await lookOutside();
      await lookOutside();
    });

    expect(hour.sources.length).toBeGreaterThan(0);
    const writes = hour.sources.filter((source) => /^\s*(INSERT|UPDATE|DELETE|ROLLBACK)\b/i.test(source));
    expect(writes).toEqual([]);
    expect(heard).toEqual([]);
  });
});
