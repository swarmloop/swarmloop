import 'reflect-metadata';
import { DataSource } from 'typeorm';
import type { RunSummary } from '../contract/api';
import { HELD_BY_PLANNER, TAKES_LONGER, WAITS_FOR_YOU, type RunEta } from '../contract/views/eta';
import { Clock } from '../core/clock';
import { RunEtaStore } from '../history/kept-figures/run-eta.store';
import { RunEntity } from '../history/runs/run.entity';
import { RunRepository } from '../history/runs/run.repository';
import { markEpic, writeRunState } from '../history/run-state';
import { storeRun } from './store-run.spec-helpers';
import type { ShownBacklog } from './shown-backlog.spec-helpers';
import { fakeBatchTimer } from './live-clients.spec-helpers';
import { LivePages } from './live-pages.spec-helpers';
import { buildScenario, EPIC, FAILED_RUN, RUNNING_RUN, stepSubtask, SUBTASK } from './live-pages-scenario.spec-helpers';
import { fakeHour } from './page-load.spec-helpers';
import { createTestApp, type TestApp } from './test-app';

/**
 * The estimate of a run is kept on its row by the one that works it out, and every page shows that one: the run list,
 * the run page with its task lines, and the backlog page. A change of it reaches each open page as a changed part, so
 * what a page holds is what a reload of it shows.
 */
describe('the estimate of a run', () => {
  let app: TestApp;
  let pages: LivePages;

  beforeEach(async () => {
    fakeBatchTimer();
    fakeHour();
    app = await createTestApp({ socket: true });
    pages = new LivePages(app);
    await buildScenario(app);
    // The split marks the epic's run as an epic, as it does when the plan of its tasks is made.
    const epic = (await app.app.get(RunRepository).findRun(EPIC))!;
    markEpic(epic, app.app.get(Clock).iso());
    await storeRun(app.app.get(RunRepository), epic);
    // The epic is running its implement step: a run with no visit yet has no estimate.
    await begunAgo(EPIC, 0);
    await pages.open();
    await settle();
  });

  afterEach(async () => {
    jest.useRealTimers();
    for (const socket of pages.sockets.splice(0)) socket.close();
    await app.close();
    jest.restoreAllMocks();
  });

  /** Every change of the runs is seen and worked out by the server's background work, and the pages take what it sent. */
  async function settle(): Promise<void> {
    await app.settled();
    await pages.settle();
  }

  const storedOf = async (key: string): Promise<RunEta | null> => {
    const row = await app.app.get(DataSource).getRepository(RunEntity).findOneByOrFail({ key });
    return row.eta === null ? null : (JSON.parse(row.eta) as RunEta);
  };

  const rowOf = (key: string): RunSummary | undefined =>
    (pages.held().active as RunSummary[]).find((row) => row.key === key);

  const taskLine = (slug: string) => pages.epic.held()?.tasks?.find((task) => task.id === slug);

  it('is stored when a run enters a step, shown the same on every page, and held by an open page as a reload shows it', async () => {
    await enterStep('review');

    const stored = await storedOf(SUBTASK);
    expect(stored).toMatchObject({ doneAt: expect.any(String) });
    expect(rowOf(SUBTASK)?.eta?.doneAt).toBe(stored?.doneAt);
    expect(taskLine('a')?.eta?.doneAt).toBe(stored?.doneAt);
    const { held, shown } = await pages.compare('subtask step');
    expect(shown.active).toEqual(expect.arrayContaining([expect.objectContaining({ key: SUBTASK })]));
    expect((held.active as RunSummary[]).map((row) => [row.key, row.eta?.doneAt])).toEqual(
      (shown.active as RunSummary[]).map((row) => [row.key, row.eta?.doneAt]),
    );
  });

  it('says a run takes longer than usual on the run list and on the run page, and its epic does too', async () => {
    await enterStep('review');

    // The subtask has been in its step far past every earlier run: the keeper stores that, and its epic follows.
    await begunAgo(SUBTASK, 600);

    expect(await storedOf(SUBTASK)).toEqual(TAKES_LONGER);
    expect(rowOf(SUBTASK)?.eta).toEqual(TAKES_LONGER);
    expect(taskLine('a')?.eta).toEqual(TAKES_LONGER);
    expect(rowOf(EPIC)?.eta).toEqual(TAKES_LONGER);
    expect(pages.epic.held()?.eta).toEqual(TAKES_LONGER);
    const { held, shown } = await pages.compare('subtask step');
    expect(held).toEqual(shown);
  });

  it('waits for you on every page while a run waits for a person, and shows a time again after', async () => {
    await enterStep('review');
    const run = (await app.app.get(RunRepository).findRun(SUBTASK))!;
    const store = app.app.get(RunEtaStore);

    await store.keep(run, WAITS_FOR_YOU);
    await settle();
    expect(rowOf(SUBTASK)?.eta).toEqual(WAITS_FOR_YOU);
    expect(taskLine('a')?.eta).toEqual(WAITS_FOR_YOU);

    await store.keep((await app.app.get(RunRepository).findRun(SUBTASK))!, {
      leftMs: 60_000,
      doneAt: '2099-01-01T00:00:00.000Z',
    });
    await settle();
    expect(rowOf(SUBTASK)?.eta?.doneAt).toBe('2099-01-01T00:00:00.000Z');
    expect(taskLine('a')?.eta?.doneAt).toBe('2099-01-01T00:00:00.000Z');
  });
  /** The run moves to `state` the way the pipeline writes it, and the page of the run is told. */
  async function move(key: string, change: Parameters<typeof writeRunState>[1]): Promise<void> {
    const runs = app.app.get(RunRepository);
    const run = (await runs.findRun(key))!;
    writeRunState(run, change);
    await storeRun(runs, run);
    await settle();
  }

  /** The visit of the run began `minutes` ago: the keeper reads the time spent from it. */
  async function begunAgo(key: string, minutes: number): Promise<void> {
    const at = new Date(app.app.get(Clock).now() - minutes * 60_000).toISOString();
    await app.app.get(DataSource).getRepository(RunEntity).update({ key }, { stepStartedAt: at });
    app.app.get(RunRepository).notify(key, ['stepStartedAt']);
    await settle();
  }

  /** The subtask's run enters `step`, and the visit begins, as the pipeline sets the start of the step. */
  async function enterStep(step: string): Promise<void> {
    await stepSubtask(app, step);
    await begunAgo(SUBTASK, 0);
  }

  const backlogView = () => (pages.held().backlog as ShownBacklog).view;
  const taskEta = (slug: string) => backlogView().tasks.find((task) => task.slug === slug)?.etaMs;
  const milestoneEta = () => backlogView().milestones.find((milestone) => milestone.number === 2)?.etaMs;

  it('follows a run through a wait and an overrun on the run list, the run page and the backlog page, each as a reload shows it', async () => {
    // Nothing waits for a person in the active milestone, so its estimate has a time to lose.
    await move(FAILED_RUN, { status: 'running', currentStep: 'implement' });
    await move(RUNNING_RUN, { status: 'running', currentStep: 'implement' });
    await begunAgo(RUNNING_RUN, 0);
    await enterStep('implement');
    expect(rowOf(RUNNING_RUN)?.eta?.leftMs).toBeGreaterThan(0);
    expect(rowOf(SUBTASK)?.eta?.leftMs).toBeGreaterThan(0);
    expect(taskEta('working')).toBeGreaterThan(0);
    expect(milestoneEta()).toBeGreaterThan(0);

    await move(RUNNING_RUN, { status: 'failed', currentStep: 'implement' });
    expect(await storedOf(RUNNING_RUN)).toEqual(HELD_BY_PLANNER);
    expect(rowOf(RUNNING_RUN)?.eta).toEqual(HELD_BY_PLANNER);
    expect(taskEta('working')).toBeNull();
    expect(milestoneEta()).toBeNull();

    await move(RUNNING_RUN, { status: 'running', currentStep: 'implement' });
    expect(rowOf(RUNNING_RUN)?.eta?.leftMs).toBeGreaterThan(0);
    expect(taskEta('working')).toBeGreaterThan(0);
    expect(milestoneEta()).toBeGreaterThan(0);

    await begunAgo(RUNNING_RUN, 600);
    expect(await storedOf(RUNNING_RUN)).toEqual(TAKES_LONGER);
    expect(rowOf(RUNNING_RUN)?.eta).toEqual(TAKES_LONGER);
    expect(taskEta('working')).toBeNull();
    // The run that takes longer is off the longest chain of the milestone, which still has a time.
    expect(milestoneEta()).toBeGreaterThan(0);

    await begunAgo(FAILED_RUN, 600);
    await begunAgo(EPIC, 600);
    // The epic's own time in implement has passed every sample, but its tasks still run: they say the time left.
    expect(rowOf(EPIC)?.eta).not.toEqual(TAKES_LONGER);
    expect(pages.epic.held()?.eta).not.toEqual(TAKES_LONGER);
    expect(milestoneEta()).toBeGreaterThan(0);
    // One number on every page: the epic's stored estimate, counted down to now, is what the run list, the run page and the backlog show.
    const epicStored = (await storedOf(EPIC))!;
    const timeLeft = Date.parse(epicStored.doneAt!) - app.app.get(Clock).now();
    expect(timeLeft).toBeGreaterThan(0);
    expect(rowOf(EPIC)?.eta?.doneAt).toBe(epicStored.doneAt);
    expect(pages.epic.held()?.eta?.doneAt).toBe(epicStored.doneAt);
    expect(taskEta('epic')).toBe(timeLeft);

    await begunAgo(SUBTASK, 600);
    expect(taskLine('a')?.eta).toEqual(TAKES_LONGER);
    expect(rowOf(EPIC)?.eta).toEqual(TAKES_LONGER);
    expect(milestoneEta()).toBeNull();
    expect(JSON.stringify(pages.held().overview)).toContain('takes longer than usual');
    const { held, shown } = await pages.compare('subtask step');
    expect(held).toEqual(shown);
  });
});
