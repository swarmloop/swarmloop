import 'reflect-metadata';
import { DataSource, IsNull } from 'typeorm';
import { RunListRows } from '../api/run-queries/run-list/rows';
import { LivePush, type OverviewQuery, type OverviewSocket } from '../api/overview/live-push';
import { REASON } from '../contract/states/run-state';
import type { OverviewView, RunsView } from '../contract/api';
import type { ViewPart } from '../contract/views/live';
import { HELD_BY_PLANNER } from '../contract/views/eta';
import { applyViewPart } from '../contract/views/live-parts';
import { backgroundWork } from '../core/runtime/background-work';
import { readFinalFigures } from '../history/figures/final-figures';
import { BacklogFacts } from '../api/overview/scopes/backlog-facts';
import type { LiveChange } from '../live/change';
import { FinalFiguresStore } from '../history/figures/final-figures.store';
import { writeRunState } from '../history/run-state';
import { RunEntity } from '../history/runs/run.entity';
import { BacklogRepository, type BacklogTaskRecord } from '../history/backlog/backlog.repository';
import { RunRepository } from '../history/runs/run.repository';
import { RunWaitEntity } from '../history/waits/run-wait.entity';
import { FAKE_MODEL_KEY } from './env.spec-helpers';
import { featureWorktree } from './runs.spec-helpers';
import { createTestApp, ScriptedFakeAgentRunner, type TestApp } from './test-app';

const KEY = 'SETTLED-1';
const QUERY: OverviewQuery = { tz: 0 };
const MERGED = { merged: { shop: { sha: null, by: null, at: '2026-02-02T10:00:00.000Z', url: null } } };
const MERGE: LiveChange = { kind: 'run', key: KEY, columns: ['state', 'mergeOutcome'] };

/** A socket that keeps the overview parts it is sent, in order. */
function stubSocket(id: string): { socket: OverviewSocket; parts: ViewPart<OverviewView>[] } {
  const parts: ViewPart<OverviewView>[] = [];
  return { socket: { id, emit: (_event, entry) => parts.push(entry.part) }, parts };
}

/** The view a socket holds once its parts are applied in order. */
function heldView(parts: ViewPart<OverviewView>[]): OverviewView | null {
  return parts.reduce<OverviewView | null>((held, part) => applyViewPart(held, part), null);
}

/** Starts the run through the HTTP API, then waits for the app to settle: the only wait of the flow. */
async function runToEnd(app: TestApp): Promise<void> {
  featureWorktree(app.root, KEY);
  const response = await fetch(`${app.url}/runs`, {
    method: 'POST',
    headers: { ...app.auth, 'content-type': 'application/json' },
    body: JSON.stringify({ key: KEY, prompt: 'Ship the field', projects: ['demo'] }),
  });
  expect(response.status).toBe(202);
  await response.json();
  await app.settled();
}

/** Puts the run on a backlog task, so the Overview's scopes count the run and its merge. */
async function onBacklog(app: TestApp): Promise<BacklogTaskRecord> {
  const backlogs = app.app.get(BacklogRepository);
  const backlog = await backlogs.saveBacklog({
    name: 'swarmloop',
    owner: 'ada',
    repositories: ['demo'],
    mergeMode: 'ok',
    paused: false,
    createdAt: '2026-02-01T00:00:00.000Z',
  });
  const task: BacklogTaskRecord = {
    key: KEY,
    attachmentsOwner: null,
    backlogId: backlog.id as number,
    milestoneId: null,
    slug: 'ship',
    title: 'Ship the field',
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
    runKey: KEY,
    runState: 'working',
    note: '',
    runNow: false,
    mergeOk: false,
    merged: {},
    madeBy: 'planner',
    position: 1,
    createdAt: '2026-02-01T00:00:00.000Z',
  };
  await backlogs.saveTask(task);
  return task;
}

/** Each test has its own app: the repository copy of a run's root is made once, so no test depends on another's order. */
async function withApp(body: (app: TestApp) => Promise<void>): Promise<void> {
  const app = await createTestApp({ runner: new ScriptedFakeAgentRunner(), env: FAKE_MODEL_KEY });
  try {
    await body(app);
  } finally {
    await app.close();
  }
}

describe('the app settles one state', () => {
  it('has no background work left after a run ends, and its stored figures and eta are written', () =>
    withApp(async (app) => {
      await runToEnd(app);

      expect(backgroundWork.left()).toEqual([]);
      expect((await app.app.get(RunRepository).findRun(KEY))?.status).toBe('done');
      const row = await app.app.get(DataSource).getRepository(RunEntity).findOneByOrFail({ key: KEY });
      expect(readFinalFigures(row)).not.toBeNull();
      expect(row.eta).toBeNull();
    }));

  it('stores the figures of a done run that has none, before settled() returns', () =>
    withApp(async (app) => {
      await runToEnd(app);
      const runs = app.app.get(DataSource).getRepository(RunEntity);
      await runs.update({ key: KEY }, { finalFigures: null });
      const row = await runs.findOneByOrFail({ key: KEY });

      // The figures are worked out in the store's queue, not awaited here: settled() is the only wait of the test.
      void app.app.get(FinalFiguresStore).of([row]);
      await app.settled();

      expect(backgroundWork.left()).toEqual([]);
      expect(readFinalFigures(await runs.findOneByOrFail({ key: KEY }))).not.toBeNull();
    }));

  it('answers the overview again once a merge is counted, before settled() returns', () =>
    withApp(async (app) => {
      await runToEnd(app);
      const task = await onBacklog(app);
      const overview = stubSocket('overview-1');
      await app.app.get(LivePush).watch(overview.socket, QUERY, (await app.app.get(RunListRows).read()).view);
      await app.app.get(RunRepository).change(KEY, (run) => {
        writeRunState(run, { status: 'done', merge: MERGED });
        // A merge counts at the time the run is done.
        run.doneAt = app.clock.iso();
      });
      // The merge also saves the task as merged, as the backlog's merge step does.
      await app.app.get(BacklogRepository).saveTask({ ...task, status: 'merged', merged: { demo: '' }, note: '' });
      // The publisher lays the batch's changes over the held backlog facts before the Overview is answered.
      await app.app.get(BacklogFacts).apply([MERGE], []);
      const view: RunsView = (await app.app.get(RunListRows).read()).view;
      const beforeRefresh = heldView(overview.parts);

      // The refresh is not awaited here: settled() is the only wait, so a pass left off the register would show.
      void app.app.get(LivePush).refresh(view, [MERGE], []);
      await app.settled();

      expect(backgroundWork.left()).toEqual([]);
      // The run's merge is in a backlog's scopes, so the answer that counts it is sent again.
      expect(heldView(overview.parts)).not.toEqual(beforeRefresh);
      const second = stubSocket('overview-2');
      await app.app.get(LivePush).watch(second.socket, QUERY, view);
      expect(heldView(overview.parts)).toEqual(heldView(second.parts));
    }));

  it('records the wait of the planner that holds the run and the estimate that shows it, before settled() returns', () =>
    withApp(async (app) => {
      await runToEnd(app);
      await app.app.get(RunRepository).change(KEY, (run) =>
        writeRunState(run, {
          status: 'waiting',
          currentStep: 'implement',
          reason: { code: REASON.loopLimit, message: 'waits for a person' },
        }),
      );
      await app.settled();

      expect(backgroundWork.left()).toEqual([]);
      const data = app.app.get(DataSource);
      const row = await data.getRepository(RunEntity).findOneByOrFail({ key: KEY });
      const open = await data.getRepository(RunWaitEntity).findOneBy({ runId: row.id, endedAt: IsNull() });
      expect(open).toMatchObject({ kind: 'held', code: REASON.loopLimit });
      expect(JSON.parse(String(row.eta))).toEqual(HELD_BY_PLANNER);
    }));
});
