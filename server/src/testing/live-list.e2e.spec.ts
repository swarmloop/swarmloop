import 'reflect-metadata';
import { storeRun } from './store-run.spec-helpers';
import type { Socket } from 'socket.io-client';
import { BacklogRepository } from '../history/backlog/backlog.repository';
import type { BacklogTaskInput } from '../history/backlog/task-rows';
import type { RunsPage } from '../contract/views/run-list';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import { writeRunState } from '../history/run-state';
import { SubtaskPort } from '../pipeline/subtasks/port';
import { createTestApp, type TestApp } from './test-app';
import { BlockAgentRunner, DEFAULT_RESEARCH } from './result-answer';
import { connect, fakeBatchTimer, HeldList, open, pass, passWhileHeld } from './live-clients.spec-helpers';
import { remember } from './runs.spec-helpers';
import { AgentCallRepository } from '../history/agent-calls/agent-call.repository';
import { seedCall } from '../history/agent-calls/agent-call.spec-helpers';
import { LiveHub } from '../live/live.hub';

const KEY = 'PROJ-900';

describe('the run list follows a run to the end', () => {
  let app: TestApp;
  const sockets: Socket[] = [];

  beforeEach(async () => {
    fakeBatchTimer();
    app = await createTestApp({
      socket: true,
      blocks: new BlockAgentRunner({ research: [{ block: { ...DEFAULT_RESEARCH, questions: ['Which field?'] } }] }),
    });
  });

  afterEach(async () => {
    jest.useRealTimers();
    for (const socket of sockets.splice(0)) socket.close();
    await app.close();
  });

  const runs = () => app.app.get(RunRepository);

  /** The pipeline holds the run while it works: the list shows a held run as running. */
  let held = true;

  async function start(): Promise<void> {
    held = true;
    jest.spyOn(app.pipeline, 'claimed').mockImplementation((key) => key === KEY && held);
    await remember(runs(), app.app.get(DocumentRepository), KEY, 'implement', 'running');
  }

  /** The run's row changes as the flow changes it: it is done, then its merge request merges. */
  async function finish(): Promise<void> {
    const run = (await runs().findRun(KEY))!;
    writeRunState(run, { status: 'done', currentStep: 'done' });
    await storeRun(runs(), run);
    await pass();
    writeRunState(run, {
      status: 'done',
      currentStep: 'done',
      merge: { merged: { demo: { sha: 'abc', by: 'person', at: new Date().toISOString(), url: null } } },
    });
    await storeRun(runs(), run);
    await pass();
    held = false;
    await pass();
  }

  it('(a) a connected client sees the run leave Active and show under Done', async () => {
    await start();
    const active = new HeldList(app, 'active', '');
    const done = new HeldList(app, 'done', '');
    await open(app, sockets, active);
    await open(app, sockets, done);
    expect(active.keys()).toEqual([KEY]);
    expect(done.keys()).toEqual([]);

    await finish();

    expect(active.keys()).toEqual([]);
    expect(done.keys()).toEqual([KEY]);
  });

  it('(b) a client away while the run finishes sees it under Done once it is back', async () => {
    await start();
    const done = new HeldList(app, 'done', '');
    const socket = await open(app, sockets, done);
    socket.disconnect();

    await finish();
    await connect(socket);
    await pass();

    expect(done.keys()).toEqual([KEY]);
    expect(done.runs.map((run) => [run.state, run.outcome])).toEqual([['done', 'merged']]);
  });

  it('(c) clients holding Done with a filter, All and Active with a filter all follow the run', async () => {
    await start();
    const doneFiltered = new HeldList(app, 'done', 'ship');
    const all = new HeldList(app, 'all', '');
    const activeFiltered = new HeldList(app, 'active', 'ship');
    await open(app, sockets, doneFiltered);
    await open(app, sockets, all);
    await open(app, sockets, activeFiltered);
    expect(activeFiltered.keys()).toEqual([KEY]);
    expect(all.keys()).toEqual([KEY]);
    expect(doneFiltered.keys()).toEqual([]);

    await finish();

    expect(activeFiltered.keys()).toEqual([]);
    expect(doneFiltered.keys()).toEqual([KEY]);
    expect(all.runs.map((run) => [run.state, run.outcome])).toEqual([['done', 'merged']]);
  });

  it('(d) a held run that stops waiting with open questions shows waiting for a person once its claim ends', async () => {
    // The pipeline still holds the run after its step wrote everything, until the driver is let go.
    let letGo: () => void = () => undefined;
    const holding = new Promise<void>((resolve) => (letGo = resolve));
    jest.spyOn(app.app.get(SubtaskPort), 'notifyParent').mockImplementationOnce(() => holding);
    await remember(runs(), app.app.get(DocumentRepository), KEY, 'research', 'waiting');
    await app.pipeline.startDetached(KEY);
    const active = new HeldList(app, 'active', '');
    await open(app, sockets, active);

    // The driver is held on purpose, so the server is not settled here: the pass sends the batch without waiting for it.
    await passWhileHeld();
    expect(active.runs.map((item) => item.state)).toEqual(['working']);

    letGo();
    await app.settled();
    await pass();

    expect(active.runs.map((item) => [item.state, item.stateReason?.code])).toEqual([['waiting', 'NEEDS_ANSWERS']]);
  });

  it('(e) a task added as a planned run appears under Planned and in its count, and under no other part, without a reload', async () => {
    const planned = new HeldList(app, 'planned', '');
    const active = new HeldList(app, 'active', '');
    const all = new HeldList(app, 'all', '');
    await open(app, sockets, planned);
    await open(app, sockets, active);
    await open(app, sockets, all);
    expect(planned.keys()).toEqual([]);

    const backlogs = app.app.get(BacklogRepository);
    const backlog = await backlogs.saveBacklog({
      name: 'swarmloop',
      owner: 'ada',
      repositories: ['demo'],
      mergeMode: 'ok',
      paused: false,
      createdAt: '2026-11-30T10:00:00Z',
    });
    const task: BacklogTaskInput = {
      backlogId: backlog.id as number,
      milestoneId: null,
      slug: 'f95',
      title: 'Ship the field',
      description: 'Add the field.',
      repositories: ['demo'],
      covers: [],
      depends: [],
      files: [],
      proof: [],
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
      createdAt: '2026-11-30T10:00:00Z',
    };
    const saved = await backlogs.saveTask(task);
    await pass();

    expect(planned.keys()).toEqual([saved.key]);
    expect(active.keys()).toEqual([]);
    expect(all.keys()).toEqual([]);
    const counts = ((await (await fetch(`${app.url}/runs?part=all`, { headers: app.auth })).json()) as RunsPage).counts;
    expect(counts).toEqual({ active: 0, 'needs-you': 0, working: 0, done: 0, planned: 1, all: 0 });
  });

  it('(g) a spend of a run reaches a held list as a part of its rows, with no read and no event of its own', async () => {
    await start();
    const active = new HeldList(app, 'active', '');
    const socket = await open(app, sockets, active);
    const seen: string[] = [];
    socket.onAny((event: string) => seen.push(event));
    expect(active.runs.map((run) => run.usd)).toEqual([0]);

    await seedCall(app.app.get(AgentCallRepository), {
      runKey: KEY,
      step: 'implement',
      usd: 0.75,
      input: 10,
      output: 5,
    });
    app.app
      .get(LiveHub)
      .log({ key: KEY, step: 'implement', at: 0, text: 'working\n', usage: { tokensIn: 10, tokensOut: 5, usd: 0.75 } });
    await pass();

    expect(active.runs.map((run) => run.usd)).toEqual([0.75]);
    expect(seen).not.toContain('usage');
    expect(seen).not.toContain('run');
  });

  it('(f) part, search, the three filters and both cursors meet on real rows', async () => {
    const backlogs = app.app.get(BacklogRepository);
    const named = (name: string) =>
      backlogs.saveBacklog({
        name,
        owner: 'ada',
        repositories: ['demo'],
        mergeMode: 'ok',
        paused: false,
        createdAt: '2026-11-30T10:00:00Z',
      });
    const shop = await named('shop');
    const blog = await named('blog');
    const merged = { merged: { demo: { sha: 'abc', by: 'person', at: '2026-11-10T10:00:00.000Z', url: null } } };
    const closed = { closed: { repo: 'demo', by: 'person', at: '2026-11-10T10:00:00.000Z' } };
    const inRange = '2026-11-10T12:00:00.000Z';

    async function seed(n: number, spec: { backlog: number; merge: typeof merged | typeof closed; endedAt: string }) {
      const key = `PROJ-${n}`;
      await remember(runs(), app.app.get(DocumentRepository), key, 'implement', 'running');
      const run = (await runs().findRun(key))!;
      writeRunState(run, { status: 'done', currentStep: 'done', doneAt: spec.endedAt, merge: spec.merge });
      run.createdAt = new Date(Date.UTC(2026, 10, 1, 10, n % 1000)).toISOString();
      run.backlogId = spec.backlog;
      run.taskId = `t${n}`;
      await storeRun(runs(), run);
    }
    // 22 runs match everything; each other run misses exactly one thing, so each filter and the search matter.
    for (let n = 1001; n <= 1022; n++) await seed(n, { backlog: shop.id as number, merge: merged, endedAt: inRange });
    await seed(1101, { backlog: blog.id as number, merge: merged, endedAt: inRange });
    await seed(1201, { backlog: shop.id as number, merge: closed, endedAt: inRange });
    await seed(1301, { backlog: shop.id as number, merge: merged, endedAt: '2026-10-01T12:00:00.000Z' });
    await seed(2001, { backlog: shop.id as number, merge: merged, endedAt: inRange });
    const read = async (cursor?: string): Promise<RunsPage> => {
      const query = new URLSearchParams({
        part: 'done',
        q: 'PROJ-1',
        backlog: 'shop',
        outcome: 'merged',
        ended: '2026-11-01T00:00:00.000Z..2026-11-30T23:59:59.999Z',
      });
      if (cursor) query.set('cursor', cursor);
      return (await (await fetch(`${app.url}/runs?${query}`, { headers: app.auth })).json()) as RunsPage;
    };

    const first = await read();

    const newest = Array.from({ length: 20 }, (_, i) => `PROJ-${1022 - i}`);
    expect(first.runs.map((run) => run.key)).toEqual(newest);
    expect(first.runs.every((run) => run.endedAt === inRange && run.steps !== undefined)).toBe(true);
    // The counts follow the three filters and not the search: PROJ-2001 is counted, PROJ-1101, -1201 and -1301 are not.
    expect(first.counts.done).toBe(23);
    expect(first.counts.all).toBe(23);
    expect(first.previous).toBeNull();
    const older = await read(first.next as string);
    expect(older.runs.map((run) => run.key)).toEqual(['PROJ-1002', 'PROJ-1001']);
    expect(older.next).toBeNull();
    expect((await read(older.previous as string)).runs.map((run) => run.key)).toEqual(newest);
  });
});
