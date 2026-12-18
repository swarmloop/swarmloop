import { describe, expect, it } from 'vitest';
import type { OverviewView } from '@contract/api';
import type { DoneLatelyItem } from '@contract/views/overview/done';
import type { RunsPage } from '@contract/views/run-list';
import type { ReadinessView } from '@contract/views/readiness';
import type { BacklogSubtaskView, BacklogView } from '@contract/backlog/backlog';
import type { BacklogFiguresView } from '@contract/backlog/figures';
import type { FlowView, HistoryView, StepView } from '@contract/api';
import type { StepEventPage } from '@contract/steps/step-events';
import { STEPS } from '@contract/steps/steps';
import { answer } from './fixture-api';
import { LISTED_BACKLOG_NAMES, MERGED_EPIC_SLUG } from './fixtures/backlog-fixtures';
import { reviewLog } from './fixtures/review-log';
import { DRAWN_RUN_KEYS } from './fixtures/listed-runs';
import { ACTIVE_RUN_KEYS, LISTED_RUN_KEYS } from './fixtures/run-fixtures';

describe('the fixture API', () => {
  it('answers the active runs: the working run, the one that waits for a person and the listed working ones', async () => {
    const { status, body } = await answer('/runs?part=active');
    expect(status).toBe(200);
    const page = body as RunsPage;
    expect(page.runs.map((run) => run.state)).toEqual(['working', 'waiting', ...ACTIVE_RUN_KEYS.map(() => 'working')]);
    expect(page.next).toBeNull();
  });

  it('answers the done runs newest first, the drawn ones leading, with the counts of the approved page', async () => {
    const page = (await answer('/runs?part=done')).body as RunsPage;
    expect(page.runs.map((run) => run.key).slice(0, DRAWN_RUN_KEYS.length)).toEqual(DRAWN_RUN_KEYS);
    expect(page.runs[0]).toMatchObject({ outcome: 'merged', usd: 3.24, backlog: { name: 'swarmloop', milestone: 6 } });
    expect(page.counts).toMatchObject({ done: 463, planned: 22 });
    expect(page.next).not.toBeNull();
  });

  it('answers the planned part with the planned runs, waiting for their turn', async () => {
    const page = (await answer('/runs?part=planned')).body as RunsPage;
    expect(page.counts.planned).toBe(22);
    expect(page.runs).toHaveLength(20);
    expect(page.next).not.toBeNull();
    expect(page.runs.every((run) => run.stateReason?.code === 'NOT_STARTED')).toBe(true);
  });

  it('answers the page and the chat of a listed run and of a listed backlog', async () => {
    const flow = (await answer(`/runs/${LISTED_RUN_KEYS[17]}`)).body as FlowView;
    expect(flow).toMatchObject({ key: 'run-listed-18', sentence: 'Title of run-listed-18 is running.' });
    for (const path of ['events', 'files', 'history', 'steps/implement', 'steps/implement/log']) {
      expect((await answer(`/runs/${LISTED_RUN_KEYS[0]}/${path}`)).status).toBe(200);
    }
    const backlog = (await answer(`/backlogs/${LISTED_BACKLOG_NAMES[14]}`)).body as BacklogView;
    expect(backlog.name).toBe('backlog-16');
    expect(backlog.owner).toBe('fixture');
    expect(backlog.milestones.some((item) => item.status === 'proposed')).toBe(false);
    expect((await answer(`/backlogs/${LISTED_BACKLOG_NAMES[0]}/messages`)).status).toBe(200);
    expect(await answer(`/backlogs/${LISTED_BACKLOG_NAMES[0]}/decisions`)).toMatchObject({
      status: 200,
      body: [expect.objectContaining({ text: expect.any(String) })],
    });
  });

  it('answers the stats whatever the days and the time zone', async () => {
    const { status, body } = await answer('/stats?days=7&tz=Europe%2FBerlin');
    expect(status).toBe(200);
    expect(body).toMatchObject({ totals: { runs: 4 } });
  });

  it('answers the Overview with the overview fixture whatever the range', async () => {
    const { status, body } = await answer('/overview?range=week&tz=-60');
    expect(status).toBe(200);
    const view = body as OverviewView;
    expect(view.period.buckets).toHaveLength(7);
    expect(view.returns.some((source) => source.retired)).toBe(true);
    expect(Object.keys(view.money)).toEqual(['reviewers', 'code', 'planning', 'backlogPlanner']);
  });

  it('answers the Overview scopes shaped as the approved picture', async () => {
    const { scopes } = (await answer('/overview?range=week&tz=-60')).body as OverviewView;
    expect(scopes.map((scope) => [scope.backlog, scope.activePercent])).toEqual([
      ['inshop-crm-legacy-rewrite', 45],
      ['swarmloop', 85],
      [null, null],
    ]);
    const [crm, , all] = scopes;
    expect(crm.milestones.map(({ number, status, block }) => [number, status, block.tasks.percent])).toEqual([
      [1, 'active', 45],
      [2, 'queued', 0],
    ]);
    expect(crm.milestones[0]).toMatchObject({ title: 'Record what the legacy system does' });
    expect(crm.milestones[0].block.tasks).toMatchObject({ merged: 10, running: 4, total: 22 });
    expect(crm.milestones[1].block.time.startedAt).toBeNull();
    expect(all.milestones).toEqual([]);
    expect(all.state).toEqual({ kind: 'moving' });
    expect(all.sinceMergeMs).toBe(153 * 60_000);
    expect(all.main).toMatchObject({ repositories: 4, green: 4, red: [] });
    expect(all.working.count).toBe(4);
    expect(crm.working.runs.map((run) => [run.sentBack, run.steps?.names[run.steps.current], run.subtasks])).toEqual([
      [7, 'implement', null],
      [0, undefined, { merged: 5, running: 1, waiting: 1, total: 7 }],
    ]);
  });

  it('answers the backlog list, the finished run, a ready server and a signed-in user', async () => {
    const backlogs = (await answer('/backlogs')).body as BacklogView[];
    expect(backlogs.map((one) => one.name)).toEqual(['swarmloop', ...LISTED_BACKLOG_NAMES]);
    const figures = (await answer('/backlog-figures')).body as BacklogFiguresView;
    expect(figures.backlogs.map((one) => one.backlog)).toEqual(['swarmloop', ...LISTED_BACKLOG_NAMES]);
    const done = (await answer('/overview/done')).body as DoneLatelyItem[];
    expect(done.map((item) => item.key)).toEqual(['run-merged']);
    const readiness = (await answer('/readiness')).body as ReadinessView;
    expect(readiness.items.every((item) => item.status === 'ok')).toBe(true);
    expect((await answer('/auth/me')).body).toMatchObject({ user: 'fixture' });
  });

  it('answers the board with tasks in several states and its chat', async () => {
    const board = (await answer('/backlogs/swarmloop')).body as BacklogView;
    expect(board.tasks.map((task) => task.status)).toEqual(expect.arrayContaining(['running', 'waiting', 'merged']));
    expect(board.tasks.some((task) => task.run?.state === 'waiting')).toBe(true);
    expect(board.tasks.some((task) => task.milestone === null)).toBe(true);
    const chat = (await answer('/backlogs/swarmloop/messages')).body as { messages: unknown[] };
    expect(chat.messages.length).toBeGreaterThan(0);
  });

  it('answers more than five merged tasks of the active milestone, one an epic whose subtasks are all merged', async () => {
    const board = (await answer('/backlogs/swarmloop')).body as BacklogView;
    const merged = board.tasks.filter((task) => task.milestone === 1 && task.status === 'merged');
    expect(merged.length).toBeGreaterThan(5);
    expect(merged.every((task) => task.mergedAt !== null)).toBe(true);
    const epic = merged.find((task) => task.slug === MERGED_EPIC_SLUG);
    expect(epic?.subtaskCounts).toEqual({ merged: 3, running: 0, waiting: 0, total: 3 });
    const lines = (await answer(`/backlogs/swarmloop/tasks/${MERGED_EPIC_SLUG}/subtasks`)).body as BacklogSubtaskView[];
    expect(lines.map((line) => line.status)).toEqual(['merged', 'merged', 'merged']);
    const running = (await answer('/backlogs/swarmloop/tasks/f122/subtasks')).body as BacklogSubtaskView[];
    expect(running.map((line) => line.status)).toEqual(['running', 'running']);
  });

  it('answers the flow of the finished run that Done lately opens, and the pictures of the run page', async () => {
    const flow = await answer('/runs/run-merged');
    expect(flow.status).toBe(200);
    expect(flow.body).toMatchObject({ key: 'run-merged' });
    const files = (await answer('/runs/run-working/files')).body as { images: { path: string }[] };
    for (const image of files.images) {
      const picture = await answer(image.path);
      expect(picture.status).toBe(200);
      expect(Buffer.isBuffer(picture.body) && picture.body.length > 0).toBe(true);
    }
  });

  it('answers the main branch of the repository the board header shows', async () => {
    const { status, body } = await answer('/repositories/shop/main');
    expect(status).toBe(200);
    expect(body).toMatchObject({ repository: 'shop', branch: 'main', state: 'green' });
  });

  it('answers the run with every step of the flow and one view for each', async () => {
    const flow = (await answer('/runs/run-working')).body as FlowView;
    expect(flow.phases.flatMap((phase) => phase.steps.map((step) => step.name))).toEqual([...STEPS]);
    expect(flow.conversation?.entries.map((entry) => entry.role)).toEqual(['person', 'planner']);
    for (const name of STEPS) {
      const { status, body } = await answer(`/runs/run-working/steps/${name}`);
      expect(status).toBe(200);
      expect((body as StepView).step).toBe(name);
    }
  });

  it('answers the events of one step, or of every step without a step query', async () => {
    const kinds = async (url: string): Promise<string[]> =>
      ((await answer(url)).body as StepEventPage).events.map((event) => `${event.step}:${event.kind}`);
    expect(await kinds('/runs/run-working/events?step=implement&after=0&limit=500')).toContain(
      'implement:command.started',
    );
    const checks = await kinds('/runs/run-working/events?step=checks&after=0&limit=500');
    expect(checks.length).toBeGreaterThan(0);
    expect(checks.every((kind) => kind.startsWith('checks:'))).toBe(true);
    const all = await kinds('/runs/run-working/events?after=0&limit=500');
    expect(all).toEqual(expect.arrayContaining(['implement:command.started', 'checks:command.started']));
  });

  it('answers the log of a step as text: the reviewer result for code-review', async () => {
    expect((await answer('/runs/run-working/steps/code-review/log')).body).toBe(reviewLog('ok'));
    for (const name of STEPS.filter((step) => step !== 'code-review')) {
      const { body } = await answer(`/runs/run-working/steps/${name}/log`);
      expect(typeof body === 'string' && body.length > 0).toBe(true);
    }
  });

  it('answers the transcript of a step with an empty page, and no transcript of an unknown step', async () => {
    expect(await answer('/runs/run-working/steps/implement/transcript')).toEqual({
      status: 200,
      body: { events: [], before: null },
    });
    expect((await answer('/runs/run-working/steps/nonsense/transcript')).status).toBe(404);
  });

  it('answers the files, the history and the settings of the pages', async () => {
    const history = (await answer('/runs/run-working/history')).body as HistoryView;
    expect(history.launches.length).toBeGreaterThan(0);
    expect((await answer('/runs/run-working/files')).body).toMatchObject({ images: expect.any(Array) });
    expect((await answer('/settings')).body).toMatchObject({ runtimes: expect.any(Array) });
  });

  it('answers 404 to another run and to a step that is none', async () => {
    expect((await answer('/runs/other-run')).status).toBe(404);
    expect((await answer('/runs/run-working/steps/nope')).status).toBe(404);
  });

  it('answers 404 to any other path, so that a call the fixtures miss shows', async () => {
    const { status, body } = await answer('/projects');
    expect(status).toBe(404);
    expect(body).toEqual({ message: 'No fixture answer for /projects' });
  });
});
