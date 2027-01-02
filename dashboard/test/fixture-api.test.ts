import { describe, expect, it } from 'vitest';
import type { OverviewView } from '@contract/api';
import type { RunsPage } from '@contract/views/run-list';
import type { ReadinessView } from '@contract/views/readiness';
import type { BacklogSubtaskView, BacklogTaskDetail, BacklogTaskName, BacklogView } from '@contract/backlog/backlog';
import type { BacklogFiguresView } from '@contract/backlog/figures';
import type { BacklogItemsPart } from '@contract/backlog/chat';
import type { FlowView, LogPage, StepView } from '@contract/api';
import type { ConversationView } from '@contract/backlog/plan-chat';
import type { RunBriefView } from '@contract/views/run-brief';
import type { StepEventPage } from '@contract/steps/step-events';
import { STEPS } from '@contract/steps/steps';
import { REPORT_POLICY, type RunFilesView } from '@contract/documents/run-files';
import { answer } from './fixture-api';
import { LISTED_BACKLOG_NAMES, MERGED_EPIC_SLUG } from './fixtures/backlog-fixtures';
import { reviewLog } from './fixtures/review-log';
import { DRAWN_RUN_KEYS, listedRuns } from './fixtures/listed-runs';
import { EPIC_KEY } from './fixtures/epic-fixtures';
import { ACTIVE_RUN_KEYS, LISTED_RUN_KEYS } from './fixtures/run-fixtures';

describe('the fixture API', () => {
  it('answers the active runs: the working run, the one that waits for a person and the listed working ones', async () => {
    const { status, body } = await answer('/runs?part=active');
    expect(status).toBe(200);
    const page = body as RunsPage;
    expect(page.runs.map((run) => run.state)).toEqual([
      'working',
      'failed',
      'waiting',
      ...ACTIVE_RUN_KEYS.map(() => 'working'),
    ]);
    const picture = page.runs.filter((run) => run.backlog?.name === 'inshop-crm-legacy-rewrite');
    expect(picture.map((run) => run.state)).toEqual(['working', 'failed', 'waiting', 'working', 'working']);
    expect(picture[1]).toMatchObject({ stateReason: { code: 'CHECK_FAILED' }, taskCounts: { merged: 6, waiting: 1 } });
    expect(picture[1]?.tasksNeedLook).toBeUndefined();
    expect(page.next).toBeNull();
  });

  it('builds the listed runs once, for the answers and the socket alike', () => {
    expect(listedRuns()).toBe(listedRuns());
  });

  it('builds the runs once: two answers give the same row objects', async () => {
    const first = (await answer('/runs?part=all')).body as RunsPage;
    const second = (await answer('/runs?part=all')).body as RunsPage;
    expect(first.runs.length).toBeGreaterThan(0);
    first.runs.forEach((run, index) => expect(second.runs[index]).toBe(run));
  });

  it('answers the done runs newest first, the drawn ones leading, with the counts of the approved page', async () => {
    const page = (await answer('/runs?part=done')).body as RunsPage;
    expect(page.runs.map((run) => run.key).slice(0, DRAWN_RUN_KEYS.length)).toEqual(DRAWN_RUN_KEYS);
    expect(page.runs[0]).toMatchObject({ outcome: 'merged', usd: 3.24, backlog: { name: 'swarmloop', milestone: 6 } });
    expect(page.counts).toMatchObject({ done: 462, planned: 22 });
    expect(page.next).not.toBeNull();
  });

  it('answers no subtasks for an epic of the picture, instead of the whole list', async () => {
    const page = (await answer('/runs?part=all&parent=run-question')).body as RunsPage;
    expect(page.runs).toEqual([]);
  });

  it('answers rows of several backlogs in the Runs table', async () => {
    const page = (await answer('/runs?part=all')).body as RunsPage;
    expect(new Set(page.runs.map((run) => run.backlog?.name)).size).toBeGreaterThan(1);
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
    for (const path of ['events', 'files', 'steps/implement', 'steps/implement/log']) {
      expect((await answer(`/runs/${LISTED_RUN_KEYS[0]}/${path}`)).status).toBe(200);
    }
    const backlog = (await answer(`/backlogs/${LISTED_BACKLOG_NAMES[14]}`)).body as BacklogView;
    expect(backlog.name).toBe('backlog-16');
    expect(backlog.owner).toBe('fixture');
    expect(backlog.milestones.find((item) => item.number === 3)?.status).toBe('accepted');
    expect((await answer(`/backlogs/${LISTED_BACKLOG_NAMES[0]}/messages`)).status).toBe(200);
    expect(await answer(`/backlogs/${LISTED_BACKLOG_NAMES[0]}/decisions`)).toMatchObject({
      status: 200,
      body: [expect.objectContaining({ text: expect.any(String) })],
    });
  });

  it('answers the stats page of the range asked, and its rows as the sort and the count ask', async () => {
    const page = await answer('/stats?range=7d&tz=-60');
    expect(page.status).toBe(200);
    expect(page.body).toMatchObject({ range: '7d', compared: true });

    const rows = await answer('/stats/runs?range=30d&tz=0&sort=cost&order=desc&all=true');
    expect((rows.body as { rows: unknown[] }).rows.length).toBeGreaterThan(10);
    const first = await answer('/stats/runs?range=30d&tz=0&sort=cost&order=desc&all=false');
    expect((first.body as { rows: unknown[] }).rows).toHaveLength(10);
  });

  it('answers the Overview with the overview fixture whatever the time zone', async () => {
    const { status, body } = await answer('/overview?tz=-60');
    expect(status).toBe(200);
    expect(Object.keys(body as OverviewView)).toEqual(['scopes']);
  });

  it('answers the Overview scopes shaped as the approved picture', async () => {
    const { scopes } = (await answer('/overview?tz=-60')).body as OverviewView;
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
    expect(crm.milestones[0].block.tasks).toMatchObject({ merged: 10, running: 5, total: 22 });
    expect(crm.milestones[1].block.time.startedAt).toBeNull();
    expect(all.milestones).toEqual([]);
    expect(all.state).toEqual({ kind: 'moving' });
    expect(all.sinceMergeMs).toBe(153 * 60_000);
    expect(all.main).toMatchObject({ repositories: 4, red: [] });
    expect(all.working.count).toBe(4);
    expect(crm.working.runs).toHaveLength(5);
    expect(crm.working.count).toBe(5);
    expect(crm.milestones[1]).toMatchObject({ title: 'The rewrite' });
    expect(crm.milestones[0]?.block.time.leftMs).toBe(37_800_000);
    expect(crm.milestones[0]?.block).toMatchObject({
      money: { total: { usd: 143.96 }, epic: { usd: 30 }, subtask: { usd: 2.19 } },
      sentBack: { review: 22, checks: 22, pipeline: 0, total: 44 },
    });
  });

  it('answers the backlog list, the finished run, a ready server and a signed-in user', async () => {
    const backlogs = (await answer('/backlogs')).body as BacklogView[];
    expect(backlogs.map((one) => one.name)).toEqual([
      'inshop-crm-legacy-rewrite',
      'swarmloop',
      ...LISTED_BACKLOG_NAMES,
    ]);
    const figures = (await answer('/backlog-figures')).body as BacklogFiguresView;
    expect(figures.backlogs.map((one) => one.backlog)).toEqual([
      'inshop-crm-legacy-rewrite',
      'swarmloop',
      ...LISTED_BACKLOG_NAMES,
    ]);
    for (const entry of figures.backlogs.slice(0, 2)) {
      expect(entry.scope.milestones[0]?.block).toMatchObject({
        tasks: { merged: 10, running: 5, total: 22 },
        money: { total: { usd: 143.96 } },
      });
      expect(entry.scope.milestones[0]?.title).toBe('Record what the legacy system does');
    }
    const readiness = (await answer('/readiness')).body as ReadinessView;
    expect(readiness.items.every((item) => item.status === 'ok')).toBe(true);
    expect((await answer('/auth/me')).body).toMatchObject({ user: 'fixture' });
  });

  it('answers the board with tasks in several states and its chat', async () => {
    const board = (await answer('/backlogs/swarmloop?milestone=all')).body as BacklogView;
    expect(board.tasks.map((task) => task.status)).toEqual(expect.arrayContaining(['running', 'waiting', 'merged']));
    expect(board.tasks.some((task) => task.run?.state === 'waiting')).toBe(true);
    expect(board.tasks.some((task) => task.milestone === null)).toBe(true);
    const chat = (await answer('/backlogs/swarmloop/messages')).body as { messages: unknown[] };
    expect(chat.messages.length).toBeGreaterThan(0);
  });

  it('answers a board with the tasks of the milestone word only, the count of every task, the task names and a task with its files', async () => {
    const first = (await answer('/backlogs/swarmloop?milestone=1')).body as BacklogView;
    const all = (await answer('/backlogs/swarmloop?milestone=all')).body as BacklogView;
    expect(first.shown).toBe(1);
    expect(first.tasks.length).toBeGreaterThan(0);
    expect(first.tasks.every((task) => task.milestone === 1)).toBe(true);
    expect(first.taskCount).toBe(all.tasks.length);
    const none = (await answer('/backlogs/swarmloop')).body as BacklogView;
    expect(none).toMatchObject({ shown: null, tasks: [], taskCount: all.tasks.length });
    const names = (await answer('/backlogs/swarmloop/task-names')).body as BacklogTaskName[];
    expect(names.map((name) => name.slug)).toEqual(all.tasks.map((task) => task.slug));
    const detail = (await answer('/backlogs/swarmloop/tasks/f95')).body as BacklogTaskDetail;
    expect(detail).toMatchObject({ slug: 'f95', task: { slug: 'f95' } });
    expect(Array.isArray(detail.files)).toBe(true);
  });

  it('answers a write to a backlog with an empty part of what it changed, and a read as before', async () => {
    const part = (await answer('/backlogs/swarmloop/tasks/f95', 'PATCH')).body as BacklogItemsPart;
    expect(part).toMatchObject({ tasks: { changed: [], removed: [] }, events: [], descriptions: [] });
    expect((await answer('/backlogs', 'POST')).body).toEqual(part);
    expect((await answer('/backlogs/swarmloop/tasks/f95')).body).toMatchObject({ slug: 'f95' });
  });

  it('answers the picture backlog with 4 running, 1 green, 40 up next and 10 merged tasks over four repositories', async () => {
    for (const name of ['swarmloop', 'inshop-crm-legacy-rewrite']) {
      const board = (await answer(`/backlogs/${name}?milestone=all`)).body as BacklogView;
      const first = board.tasks.filter((task) => task.milestone === 1);
      expect(first.filter((task) => task.status === 'running')).toHaveLength(4);
      expect(first.filter((task) => task.status === 'green')).toHaveLength(1);
      expect(first.filter((task) => task.status === 'waiting')).toHaveLength(40);
      expect(first.filter((task) => task.status === 'merged')).toHaveLength(10);
      expect(board.repositories).toHaveLength(4);
      expect(board.milestones.map((one) => one.title).slice(0, 2)).toEqual([
        'Record what the legacy system does',
        'The rewrite',
      ]);
      expect(board.milestones).toHaveLength(20);
      expect(board.milestones.at(-1)?.title).toHaveLength(80);
    }
    const picture = (await answer('/backlogs/inshop-crm-legacy-rewrite?milestone=all')).body as BacklogView;
    const exported = picture.tasks.find((task) => task.slug === 'settings-export');
    expect(exported?.run).toMatchObject({ state: 'waiting', stateReason: { code: 'READY_TO_MERGE' } });
  });

  it('answers more than five merged tasks of the active milestone, one an epic whose subtasks are all merged', async () => {
    const board = (await answer('/backlogs/swarmloop?milestone=all')).body as BacklogView;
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

  it('answers the flow of the finished run, and the pictures of the run page', async () => {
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
    expect(flow).not.toHaveProperty('conversation');
    expect(flow.brief).toEqual({ planned: false });
    const conversation = (await answer('/runs/run-working/conversation')).body as ConversationView;
    expect(conversation.entries.map((entry) => entry.role)).toEqual(['person', 'planner', 'planner']);
    for (const name of STEPS) {
      const { status, body } = await answer(`/runs/run-working/steps/${name}`);
      expect(status).toBe(200);
      expect((body as StepView).step).toBe(name);
    }
  });

  it('shapes the working run as the picture draws it: attempt 6 running a command, four returns, five figures and samples', async () => {
    const flow = (await answer('/runs/run-working')).body as FlowView;
    expect(flow.phases.flatMap((phase) => phase.steps).find((step) => step.name === 'implement')?.attempts).toBe(6);
    expect(flow.returns.map((entry) => [entry.from, entry.count])).toEqual([['code-review', 4]]);
    expect(flow).toMatchObject({ startedBy: 'inshop', metrics: { tokens: 14_200_000, usd: 10.32 } });
    expect(flow.mainAtStart).toEqual([{ repository: 'swarmloop', state: 'red' }]);
    const implement = (await answer('/runs/run-working/steps/implement')).body as StepView;
    const running = implement.visits.at(-1);
    expect(implement.visits).toHaveLength(6);
    expect(running).toMatchObject({ attempt: 6, status: 'running', now: { command: expect.any(String) } });
    expect(running?.samples.length).toBeGreaterThan(10);
    expect(implement.descriptor.agent?.model).toBe('claude-sonnet-5-5');
    expect(flow.updatedAt).toBe('2026-01-01T11:31:00.000Z');
    const board = Object.fromEntries(flow.phases.flatMap((phase) => phase.steps).map((step) => [step.name, step]));
    expect([board.plan.attempts, board.checks.attempts, board['implement-improve'].attempts]).toEqual([9, 4, 4]);
    expect(board['code-review']).toMatchObject({ status: 'returned', attempts: 4 });
    const checks = (await answer('/runs/run-working/steps/checks')).body as StepView;
    expect(checks.visits[0].preparedMs).toBeGreaterThan(0);
    expect(checks.commands?.length).toBeGreaterThan(0);
  });

  it('answers the epic with its subtasks in several states, a merge queue and, in its brief, decisions and a plan', async () => {
    const flow = (await answer(`/runs/${EPIC_KEY}`)).body as FlowView;
    expect(flow.tasks?.map((task) => task.status)).toEqual([
      'merged',
      'blocked',
      'running',
      'green',
      'waiting',
      'merged',
    ]);
    expect(flow.tasks?.[1].run?.stateReason?.code).toBe('NEEDS_ANSWERS');
    expect(flow.mergeQueue).toEqual([{ id: 'd', title: 'Add the time zone setting' }]);
    expect(flow).toMatchObject({ taskLine: expect.any(String), epic: { usd: 12.5 }, planRevision: { version: 1 } });
    expect(flow).not.toHaveProperty('decisions');
    const brief = (await answer(`/runs/${EPIC_KEY}/brief`)).body as RunBriefView;
    expect(brief.decisions.map((decision) => decision.task)).toEqual([
      'Store times in UTC',
      'Show the times in the list',
    ]);
    expect(brief.requirements?.plan?.items).toHaveLength(2);
    expect((await answer(`/runs/${EPIC_KEY}/steps/implement`)).status).toBe(200);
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

  it('answers the log of a step as a page with its messages: the reviewer result for code-review', async () => {
    const review = (await answer('/runs/run-working/steps/code-review/log')).body as LogPage;
    expect(review).toMatchObject({ text: reviewLog('ok'), from: 0 });
    expect(review.messages?.length).toBeGreaterThan(0);
    for (const name of STEPS.filter((step) => step !== 'code-review')) {
      const page = (await answer(`/runs/run-working/steps/${name}/log`)).body as LogPage;
      expect(page.text.length).toBeGreaterThan(0);
      expect(page.messages?.map((message) => message.text)).toEqual([`${name} ran as planned`, 'process exited 0']);
    }
  });

  it('answers the transcript of a step with an empty page, and no transcript of an unknown step', async () => {
    expect(await answer('/runs/run-working/steps/implement/transcript')).toEqual({
      status: 200,
      body: { events: [], before: null },
    });
    expect((await answer('/runs/run-working/steps/nonsense/transcript')).status).toBe(404);
  });

  it('answers the files and the settings of the pages', async () => {
    expect((await answer('/runs/run-working/files')).body).toMatchObject({ images: expect.any(Array) });
    expect((await answer('/settings')).body).toMatchObject({ runtimes: expect.any(Array) });
  });

  it('answers the report the browser check kept: listed with its files, its page and its folder under the policy', async () => {
    const files = (await answer('/runs/run-working/files')).body as RunFilesView;
    expect(files.reports).toEqual([expect.objectContaining({ attempt: 4, repo: 'swarmloop', index: 2 })]);
    expect(files.checkFiles.filter((file) => file.kind === 'image')).toHaveLength(2);
    expect(files.checkFiles.filter((file) => file.index === 2)).toHaveLength(12);

    const page = await answer(files.reports[0].path);
    expect(page.status).toBe(200);
    expect(page.body).toContain('<h1>Test report</h1>');
    expect(page.headers).toMatchObject({
      'Content-Security-Policy': REPORT_POLICY,
      'Content-Type': 'text/html; charset=utf-8',
    });
    const picture = await answer(files.reports[0].path.replace('index.html', 'own.png'));
    expect([picture.status, picture.headers?.['Content-Security-Policy']]).toEqual([200, REPORT_POLICY]);
    const archive = await answer(files.reports[0].archive);
    expect([archive.status, archive.headers?.['Content-Type']]).toEqual([200, 'application/zip']);
  });

  it('answers the conversation, the brief and the stored documents of the run', async () => {
    expect((await answer('/runs/run-working/conversation')).body).toMatchObject({ composer: 'plan', questions: [] });
    expect((await answer('/runs/run-working/brief')).body).toMatchObject({
      brief: { planned: false },
      requirements: { title: 'PROJ-30 Ship the field' },
      planRevision: { version: 1 },
      decisions: [],
    });
    expect((await answer('/runs/run-working/documents/requirements')).body).toMatchObject({
      kind: 'requirements',
      createdAt: expect.any(String),
    });
    expect((await answer('/runs/run-working/documents/coverage')).status).toBe(404);
  });

  it('answers 404 to another run and to a step that is none', async () => {
    expect((await answer('/runs/other-run')).status).toBe(404);
    expect((await answer('/runs/run-working/steps/nope')).status).toBe(404);
  });

  it('answers the picture run: an open question of eight pictures at their real sizes, and its plan chat entry', async () => {
    const flow = (await answer('/runs/run-pictures')).body as FlowView;
    const parts = flow.items[0]?.parts;
    expect(flow.items).toHaveLength(1);
    expect(parts?.attachments).toHaveLength(8);
    const explanation = parts?.decide.split('\n\n').at(-1) ?? '';
    expect(explanation.length).toBeGreaterThan(600);
    expect(explanation.length).toBeLessThan(800);
    const sizes: [number, number][] = [];
    for (const file of parts?.attachments ?? []) {
      const { status, body } = await answer(file.path ?? '');
      expect(status).toBe(200);
      const bytes = body as Buffer;
      expect(bytes.length).toBe(file.size);
      sizes.push([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]);
    }
    expect(Math.max(...sizes.map(([, height]) => height))).toBe(2746);
    expect(sizes).toContainEqual([375, 2746]);
    expect(sizes).toContainEqual([1425, 1658]);
    const pairs = (parts?.attachments ?? []).map((file) => file.pair);
    expect(new Set(pairs).size).toBe(4);
    expect(parts?.attachments?.map((file) => file.label?.split(':')[0])).toEqual(
      Array.from({ length: 4 }, () => ['New look', 'Now']).flat(),
    );

    const chat = (await answer('/runs/run-pictures/conversation')).body as ConversationView;
    expect(chat.entries.map((entry) => [entry.key, entry.kind, entry.attachments])).toEqual([
      [parts?.entry, 'escalation', parts?.attachments],
    ]);
    expect((await answer('/runs/run-pictures/steps/plan')).status).toBe(200);
    expect(((await answer('/runs/run-pictures/files')).body as RunFilesView).images).toEqual([]);
    expect((await answer('/runs/run-working')).status).toBe(200);
  });

  it('answers 404 to any other path, so that a call the fixtures miss shows', async () => {
    const { status, body } = await answer('/projects');
    expect(status).toBe(404);
    expect(body).toEqual({ message: 'No fixture answer for /projects' });
  });

  it('opens a drop backlog with two milestones, and a delete of the second leaves it and its tasks out of every later read', async () => {
    const name = 'drop-fixture-api';
    const before = (await answer(`/backlogs/${name}?milestone=all`)).body as BacklogView;
    expect(before.milestones.map((item) => item.number)).toEqual([1, 2]);
    expect(before.tasks.filter((item) => item.milestone === 2)).toHaveLength(2);

    const part = (await answer(`/backlogs/${name}/milestones/2`, 'DELETE')).body as BacklogItemsPart;

    expect(part.milestones.order).toEqual(['1']);
    expect(part.tasks.removed).toEqual(['drop-one', 'drop-two']);
    const after = (await answer(`/backlogs/${name}?milestone=all`)).body as BacklogView;
    expect(after.milestones.map((item) => item.number)).toEqual([1]);
    expect(after.tasks.map((item) => item.slug)).toEqual(['steady']);
    const figures = (await answer('/backlog-figures')).body as BacklogFiguresView;
    expect(figures.backlogs.find((item) => item.backlog === name)?.scope.milestones.map((item) => item.number)).toEqual(
      [1],
    );
  });
});
