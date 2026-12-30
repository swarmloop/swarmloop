import 'reflect-metadata';
import type { Socket } from 'socket.io-client';
import type { OverviewView } from '../contract/api';
import type { BacklogView } from '../contract/backlog/backlog';
import type { ViewPart } from '../contract/views/live';
import { applyViewPart } from '../contract/views/live-parts';
import type { RunsPage } from '../contract/views/run-list';
import { BacklogRepository, type BacklogTaskRecord } from '../history/backlog/backlog.repository';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import {
  askOverview,
  connect,
  fakeBatchTimer,
  HeldList,
  newSocket,
  pass,
  type RunsEntry,
} from './live-clients.spec-helpers';
import { remember } from './runs.spec-helpers';
import { createTestApp, type TestApp } from './test-app';

const WORKING = 'PROJ-510';
const WAITING = 'PROJ-511';
const BACKLOG = 'swarmloop';
const NOW = '2026-11-21T10:00:00Z';

/** A backlog task of a run, in milestone 1: the backlog view and the milestone figures count it by its status and run. */
function taskOf(backlogId: number, milestoneId: number, key: string, position: number): BacklogTaskRecord {
  return {
    key,
    attachmentsOwner: null,
    backlogId,
    milestoneId,
    slug: `task-${key.slice(-3)}`,
    title: `Task ${key}`,
    description: '',
    repositories: ['demo'],
    covers: [],
    depends: [],
    files: [],
    proof: [],
    attachments: [],
    manual: false,
    fixesMain: null,
    tunesChecks: null,
    status: 'running',
    runKey: key,
    runState: 'working',
    note: '',
    runNow: false,
    mergeOk: false,
    merged: {},
    madeBy: 'planner',
    position,
    createdAt: NOW,
  };
}

/** The keys of the backlog's tasks that count as running: running, or green and waiting for their merge. */
function runningKeys(view: BacklogView): string[] {
  return view.tasks
    .filter((task) => task.status === 'running' || task.status === 'green')
    .map((task) => task.key)
    .sort();
}

describe('a working run and a run that waits on its merge, in one backlog', () => {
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

  /** The backlog with one active milestone, its two tasks, and both runs: one working, one done and waiting on its merge. */
  async function plan(): Promise<void> {
    const backlogs = app.app.get(BacklogRepository);
    const backlog = await backlogs.saveBacklog({
      name: BACKLOG,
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
    const documents = app.app.get(DocumentRepository);
    await remember(runs(), documents, WORKING, 'implement', 'running');
    const waiting = await remember(runs(), documents, WAITING, 'merge-request', 'running');
    await runs().release(waiting, { status: 'done', doneAt: NOW });
    await backlogs.saveTask(taskOf(backlog.id as number, milestone.id as number, WORKING, 1));
    await backlogs.saveTask(taskOf(backlog.id as number, milestone.id as number, WAITING, 2));
    await pass();
  }

  /** The run list the dashboard's left panel holds: a socket that watches the active part and keeps its counts. */
  async function watchList(): Promise<HeldList> {
    const list = new HeldList(app, 'active', '');
    const socket = await newSocket(app, sockets);
    socket.on('runs', (entry: RunsEntry) => list.onRuns(entry));
    await connect(socket);
    await list.watch(socket);
    await pass();
    return list;
  }

  /** The Overview the dashboard holds: a socket that asks for it and keeps the latest event. */
  async function watchOverview(): Promise<() => OverviewView | undefined> {
    const socket = await newSocket(app, sockets);
    const received: OverviewView[] = [];
    socket.on('overview', (entry: { part: ViewPart<OverviewView> }) =>
      received.push(applyViewPart(received.at(-1) ?? null, entry.part) as OverviewView),
    );
    await connect(socket);
    await askOverview(socket, { tz: 0 });
    return () => received.at(-1);
  }

  async function readRuns(): Promise<RunsPage> {
    return (await fetch(`${app.url}/runs?part=active&q=`, { headers: app.auth })).json() as Promise<RunsPage>;
  }

  async function readBacklog(): Promise<BacklogView> {
    const response = await fetch(`${app.url}/backlogs/${BACKLOG}?milestone=all`, { headers: app.auth });
    return (await response.json()) as BacklogView;
  }

  it('counts both in the run list, Working now, the milestone and the backlog, then the merge moves the waiting one to done in each', async () => {
    await plan();
    const list = await watchList();
    const overview = await watchOverview();
    const scope = () => overview()?.scopes.find(({ backlog }) => backlog === BACKLOG);

    expect(list.counts).toMatchObject({ active: 2, working: 2, done: 0 });
    expect((await readRuns()).counts).toMatchObject({ active: 2, working: 2, done: 0 });
    expect(
      scope()
        ?.working.runs.map((run) => run.key)
        .sort(),
    ).toEqual([WORKING, WAITING]);
    expect(scope()?.milestones[0].block.tasks).toMatchObject({ merged: 0, running: 2, total: 2 });
    expect(runningKeys(await readBacklog())).toEqual([WORKING, WAITING]);

    await runs().release((await runs().findRun(WAITING))!, {
      status: 'done',
      doneAt: NOW,
      merge: { merged: { demo: { sha: 'abc', by: null, at: NOW, url: null } } },
    });
    await pass();

    expect(list.counts).toMatchObject({ active: 1, working: 1, done: 1 });
    expect(scope()?.working.runs.map((run) => run.key)).toEqual([WORKING]);
    expect(scope()?.milestones[0].block.tasks).toMatchObject({ merged: 1, running: 1, total: 2 });
    expect(runningKeys(await readBacklog())).toEqual([WORKING]);
    expect((await readRuns()).counts).toMatchObject({ active: 1, working: 1, done: 1 });
  });
});
