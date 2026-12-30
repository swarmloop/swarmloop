import { DataSource } from 'typeorm';
import { meterDatabase } from '../../api/database-meter.spec-helpers';
import { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { BacklogChatRepository } from '../../history/backlog/chat.repository';
import { PhaseTimes } from '../../core/output/phase-times';
import { writeRunState } from '../../history/run-state';
import { backlogHarness } from './main/backlog.spec-helpers';
import type { BacklogChange } from '../../live/change';
import { backlogQueriesOn } from './queries.spec-helpers';

type Harness = Awaited<ReturnType<typeof backlogHarness>>;

async function withHarness(body: (harness: Harness) => Promise<void>): Promise<void> {
  const harness = await backlogHarness();
  try {
    await body(harness);
  } finally {
    await harness.scheduler().onModuleDestroy();
    await harness.db.close();
  }
}

/** A paid call to a run (`runKey`) or to a planner turn (`turnKey`): the call writer keeps its cost in the figures. */
async function paid(
  harness: Harness,
  scope: { runKey: string; step: string } | { turnKey: string },
  usd: number,
  chatId: string,
): Promise<void> {
  const calls = harness.db.app.get(AgentCallRepository);
  const id = await calls.open({
    kind: 'call',
    startedAt: harness.db.clock.iso(),
    resumed: false,
    runtime: 'claude',
    model: 'claude-opus-5-5',
    requestText: 'do it',
    ...scope,
    chatId,
  });
  await calls.addRequest(id, {
    model: 'claude-opus-5-5',
    input: 1,
    cacheRead: 0,
    cacheWrite: 0,
    output: 1,
    usd,
    price: { input: 5, output: 25 },
  });
}

const spend = (harness: Harness, runKey: string, usd: number, chatId: string): Promise<void> =>
  paid(harness, { runKey, step: 'implement' }, usd, chatId);

describe('BacklogQueries view', () => {
  it('times its reads as phases when the caller keeps phase times', () =>
    withHarness(async (h) => {
      await h.seedBacklog('shop');
      const phases = new PhaseTimes(h.db.clock);

      await backlogQueriesOn(h.db.app, h.db.clock).view('shop', 'all', phases);

      expect(phases.line()).toMatch(/^tasks \d+ ms, figures \d+ ms$/);
    }));

  it("shows a task's figures and a milestone's cost with its two parts, and no turn in a task's cost", () =>
    withHarness(async (h) => {
      const backlog = await h.seedBacklog('shop');
      const id = backlog.id as number;
      const milestone = await h.seedMilestone(id, 1);
      await h.seedTask(id, 'pay', { milestoneId: milestone.id as number, runKey: 'pay-1', status: 'running' });
      await h.markSplit('pay-1');
      const parent = (await h.runs.findRun('pay-1'))!;
      await h.runs.openSubtask('pay-1-a', parent.id, 'a');
      await spend(h, 'pay-1', 1, 'chat-1');
      await spend(h, 'pay-1-a', 2, 'chat-2');
      const chat = h.db.app.get(BacklogChatRepository);
      const turn = { backlogId: id, status: 'done' as const, reason: '', nextTryAt: null, createdAt: h.db.clock.iso() };
      await chat.saveTurn({ ...turn, turnKey: 'in-m1', milestoneId: milestone.id, usd: 0 });
      await chat.saveTurn({ ...turn, turnKey: 'in-none', milestoneId: null, usd: 0 });
      await paid(h, { turnKey: 'in-m1' }, 0.5, 'chat-3');
      await paid(h, { turnKey: 'in-none' }, 4, 'chat-4');

      const view = await backlogQueriesOn(h.db.app, h.db.clock).view('shop', 1);

      expect(view.tasks[0]).toMatchObject({
        usd: 3,
        mergedAt: null,
        subtaskCounts: { merged: 0, running: 1, waiting: 0, total: 1 },
      });
      expect((await backlogQueriesOn(h.db.app, h.db.clock).subtaskLines('shop', 'pay'))[0]).toMatchObject({
        runKey: 'pay-1-a',
        usd: 2,
      });

      const merge = { merged: { web: { sha: 'abc', by: null, at: '2026-01-01T00:00:00.000Z', url: null } } };
      await h.runs.change('pay-1-a', (row) => writeRunState(row, { status: 'done', merge }));
      await h.runs.change('pay-1', (row) =>
        writeRunState(row, { status: 'done', merge, doneAt: '2026-02-03T04:05:06.000Z' }),
      );
      const merged = await backlogQueriesOn(h.db.app, h.db.clock).view('shop', 1);

      expect(merged.tasks[0]).toMatchObject({
        mergedAt: '2026-02-03T04:05:06.000Z',
        subtaskCounts: { merged: 1, running: 0, waiting: 0, total: 1 },
      });
      expect(view.milestones[0].cost).toEqual({ usd: 3.5, tasksUsd: 3, plannerUsd: 0.5 });
      expect(view.milestones[0].etaMs).toBeGreaterThan(0);
    }));
});

/** A backlog `shop` with an active M1 of every kind of task, a proposed M2, and a backlog `lab` with no active milestone. */
async function seedShop(h: Harness): Promise<void> {
  const shop = await h.seedBacklog('shop', { repositories: ['web', 'api'], paused: true, mergeMode: 'ok' });
  const m1 = await h.seedMilestone(shop.id as number, 1);
  const m2 = await h.seedMilestone(shop.id as number, 2, 'proposed');
  const inM1 = { milestoneId: m1.id as number };
  await h.seedTask(shop.id as number, 'merged', { ...inM1, status: 'merged' });
  await h.seedTask(shop.id as number, 'skipped', { ...inM1, status: 'skipped' });
  await h.seedTask(shop.id as number, 'run', { ...inM1, runKey: 'run-1', status: 'running', depends: ['merged'] });
  await h.seedTask(shop.id as number, 'split', { ...inM1, runKey: 'split-1', status: 'running' });
  await h.markSplit('split-1');
  await h.runs.openSubtask('split-1-a', (await h.runs.findRun('split-1'))!.id, 'a');
  await h.seedTask(shop.id as number, 'planned', { ...inM1, depends: ['run', 'later'] });
  await h.seedTask(shop.id as number, 'other', { milestoneId: m2.id as number, status: 'merged' });
  await spend(h, 'run-1', 1.5, 'chat-1');
  await spend(h, 'split-1', 1, 'chat-2');
  await spend(h, 'split-1-a', 2, 'chat-3');
  const chat = h.db.app.get(BacklogChatRepository);
  const turn = { backlogId: shop.id as number, status: 'done' as const, reason: '', nextTryAt: null };
  await chat.saveTurn({ ...turn, turnKey: 'in-m1', milestoneId: m1.id, usd: 0, createdAt: h.db.clock.iso() });
  await chat.saveTurn({ ...turn, turnKey: 'in-none', milestoneId: null, usd: 0, createdAt: h.db.clock.iso() });
  await paid(h, { turnKey: 'in-m1' }, 0.25, 'chat-4');
  await paid(h, { turnKey: 'in-none' }, 9, 'chat-5');
  const lab = await h.seedBacklog('lab');
  await h.seedMilestone(lab.id as number, 1, 'proposed');
  // Past the harness's fixed creation time, so the last task is the newest change.
  h.db.clock.advance(400 * 24 * 60 * 60 * 1000);
  await h.seedTask(shop.id as number, 'last', { ...inM1 });
}

describe('BacklogQueries list', () => {
  it('summarizes each backlog as its full view shows it', () =>
    withHarness(async (h) => {
      await seedShop(h);
      const changed = h.db.clock.iso();
      const shopId = (await h.db.app.get(BacklogRepository).findBacklog('shop'))!.id as number;
      const chat = h.db.app.get(BacklogChatRepository);
      await chat.addPersonMessage(shopId, 'first', 'message-first', []);
      h.db.clock.advance(60 * 60 * 1000);
      const second = await chat.addPersonMessage(shopId, 'second', 'message-second', []);
      const queries = backlogQueriesOn(h.db.app, h.db.clock);

      const [shop, lab] = await queries.list();

      expect(shop).toEqual({
        name: 'shop',
        repositories: ['web', 'api'],
        paused: true,
        mergeMode: 'ok',
        milestones: [
          { number: 1, title: 'M1', status: 'active' },
          { number: 2, title: 'M2', status: 'proposed' },
        ],
        changedAt: changed,
        lastMessageAt: second!.createdAt,
      });
      expect(lab).toMatchObject({ name: 'lab', repositories: ['web'], lastMessageAt: null });
    }));

  it('reads no description, decision, event or requirement', () =>
    withHarness(async (h) => {
      await seedShop(h);
      const queries = backlogQueriesOn(h.db.app, h.db.clock);
      const before = await queries.list();
      const db = h.db.app.get(DataSource);
      const hidden = ['backlog_decisions', 'backlog_events', 'backlog_requirements'];
      try {
        for (const table of hidden) await db.query(`ALTER TABLE ${table} RENAME TO hidden_${table}`);
        await db.query('ALTER TABLE runs RENAME COLUMN prompt TO hidden_prompt');

        expect(await queries.list()).toEqual(before);
      } finally {
        await db.query('ALTER TABLE runs RENAME COLUMN hidden_prompt TO prompt');
        for (const table of hidden) await db.query(`ALTER TABLE hidden_${table} RENAME TO ${table}`);
      }
    }));

  it('times its read as a phase', () =>
    withHarness(async (h) => {
      const phases = new PhaseTimes(h.db.clock);

      await backlogQueriesOn(h.db.app, h.db.clock).list(phases);

      expect(phases.line()).toMatch(/^backlogs \d+ ms$/);
    }));
});

function changeOf(overrides: Partial<BacklogChange>): BacklogChange {
  return {
    backlog: 'shop',
    own: false,
    mergeMode: false,
    tasks: [],
    descriptions: [],
    removedTasks: [],
    milestones: [],
    firstDecisionId: null,
    endedDecisionIds: [],
    requirements: false,
    events: 0,
    ...overrides,
  };
}

describe('BacklogQueries itemsPart', () => {
  it('reads only the task rows and the milestones the change names, as the whole view shows them', () =>
    withHarness(async (h) => {
      await seedShop(h);
      const queries = backlogQueriesOn(h.db.app, h.db.clock);
      const view = await queries.view('shop', 'all');

      const part = await queries.itemsPart(changeOf({ tasks: ['run', 'split'], descriptions: ['run'] }));

      // `planned` waits for `run`, so its row is rebuilt with the rows the change names.
      expect(part.tasks.changed).toEqual(view.tasks.filter((task) => ['run', 'split', 'planned'].includes(task.slug)));
      expect(part.tasks.order).toEqual(view.tasks.map((task) => task.slug));
      expect(part.milestones.changed).toEqual([view.milestones[0]]);
      expect(part.milestones.changed[0].cost).toEqual({ usd: 4.75, tasksUsd: 4.5, plannerUsd: 0.25 });
      expect(part.milestones.order).toEqual(view.milestones.map((item) => String(item.number)));
      expect(part.descriptions).toEqual([
        { slug: 'run', revision: expect.any(Number), description: expect.any(String) },
      ]);
      expect(part).toMatchObject({
        tasks: { removed: [] },
        subtasks: {},
        decisions: [],
        events: [],
        lastDecisionId: null,
        briefs: {},
      });
      expect(part).not.toHaveProperty('own');
      expect(part).not.toHaveProperty('requirements');
    }));

  it("reads the lines of an epic's changed subtasks, with the run keys of all its lines in order", () =>
    withHarness(async (h) => {
      await seedShop(h);
      const queries = backlogQueriesOn(h.db.app, h.db.clock);
      const lines = await queries.subtaskLines('shop', 'split');

      const part = await queries.itemsPart(
        changeOf({ tasks: ['split'] }),
        undefined,
        new Map([['split', new Set(['split-1-a'])]]),
      );

      expect(part.subtasks).toEqual({
        split: { changed: lines, removed: [], order: lines.map((line) => line.runKey) },
      });
      expect(lines.map((line) => line.runKey)).toEqual(['split-1-a']);
      expect((await queries.itemsPart(changeOf({ tasks: ['split'] }))).subtasks).toEqual({});
    }));

  it('reads the backlog fields, every task row and the requirements when they changed', () =>
    withHarness(async (h) => {
      await seedShop(h);
      const queries = backlogQueriesOn(h.db.app, h.db.clock);
      const view = await queries.view('shop', 'all');

      const part = await queries.itemsPart(changeOf({ own: true, mergeMode: true, requirements: true }));

      expect(part.own).toEqual({
        repositories: view.repositories,
        readOnly: view.readOnly,
        mergeMode: view.mergeMode,
        paused: view.paused,
      });
      expect(part.tasks.changed).toEqual(view.tasks);
      expect(part.requirements).toEqual(view.requirements);
    }));

  it('takes the milestones the change names with those of the rows, and no task row for a pause', () =>
    withHarness(async (h) => {
      await seedShop(h);
      const queries = backlogQueriesOn(h.db.app, h.db.clock);
      const view = await queries.view('shop', 'all');

      const moved = await queries.itemsPart(changeOf({ tasks: ['other'], milestones: [1] }));
      const paused = await queries.itemsPart(changeOf({ own: true }));

      expect(moved.milestones.changed).toEqual(view.milestones);
      expect(paused.own).toBeDefined();
      expect(paused.tasks.changed).toEqual([]);
      expect(paused.milestones.changed).toEqual([]);
    }));

  it('takes the merge requests of a task from the memory unless the task is to be read again, or every task is', () =>
    withHarness(async (h) => {
      await seedShop(h);
      const queries = backlogQueriesOn(h.db.app, h.db.clock);
      const stored = 'project: web\niid: 1\nurl: https://host.example/web/1\ndraft: false\n';
      await h.db.app.get(DocumentRepository).putDocument((await h.runs.findRun('run-1'))!, 'merge_request', stored);
      const view = await queries.view('shop', 'all');
      const change = changeOf({ tasks: ['run'] });
      const held = () => new Map([['run-1', ['https://held.example/1']]]);
      const mergeRequestsOf = (part: Awaited<ReturnType<typeof queries.itemsPart>>) =>
        part.tasks.changed[0].mergeRequests;

      const memory = { known: held(), reread: new Set<string>() };
      const kept = await queries.itemsPart(change, memory);
      const again = await queries.itemsPart(change, { known: held(), reread: new Set(['run']) });
      const everything = await queries.itemsPart(change, { known: held(), reread: 'all' });
      const none = await queries.itemsPart(change);

      expect(mergeRequestsOf(kept)).toEqual(['https://held.example/1']);
      expect(mergeRequestsOf(again)).toEqual(['https://host.example/web/1']);
      expect(mergeRequestsOf(everything)).toEqual(['https://host.example/web/1']);
      expect(none.tasks.changed).toEqual(view.tasks.filter((task) => ['run', 'planned'].includes(task.slug)));
      expect(memory.known.get('run-1')).toEqual(['https://held.example/1']);
    }));

  it('sends the order the memory holds and reads the task slugs only without one', () =>
    withHarness(async (h) => {
      await seedShop(h);
      const queries = backlogQueriesOn(h.db.app, h.db.clock);
      const view = await queries.view('shop', 'all');
      const change = changeOf({ tasks: ['run'] });
      const known = () => new Map<string, string[]>();
      const own = await queries.itemsPart(change, { known: known(), reread: new Set<string>() });
      const none = await queries.itemsPart(change);
      const slugs = h.db.app.get<unknown>(BacklogRepository) as Record<string, () => Promise<never>>;
      slugs.taskSlugs = () => Promise.reject(new Error('the task slugs were read'));

      const held = await queries.itemsPart(change, { known: known(), reread: new Set<string>(), order: ['b', 'a'] });

      expect(own.tasks.order).toEqual(view.tasks.map((task) => task.slug));
      expect(none.tasks.order).toEqual(view.tasks.map((task) => task.slug));
      expect(held.tasks.order).toEqual(['b', 'a']);
    }));

  it('the decisions tail by id: the decisions from the first id the change names, with their ids and the newest', () =>
    withHarness(async (h) => {
      const shop = await h.seedBacklog('shop');
      const backlogs = h.db.app.get(BacklogRepository);
      const ids: number[] = [];
      const lines = [
        { text: 'one', saidBy: 'person' as const },
        { text: 'two', saidBy: 'planner' as const },
        { text: 'three', saidBy: 'planner' as const },
      ];
      for (const { text, saidBy } of lines) {
        const saved = await backlogs.addDecision({
          backlogId: shop.id as number,
          text,
          who: 'owner',
          saidBy,
          createdAt: h.db.clock.iso(),
        });
        ids.push(saved.id as number);
      }
      await backlogs.recordEvent(shop.id as number, 'a', 'action', { action: 'x' });
      const queries = backlogQueriesOn(h.db.app, h.db.clock);
      const view = await queries.view('shop', 'all');

      const part = await queries.itemsPart(changeOf({ firstDecisionId: ids[1], events: 1 }));
      const { result: none, sources } = await meterDatabase(h.db.app.get(DataSource)).measure(() =>
        queries.itemsPart(changeOf({})),
      );

      expect(part.decisions.map(({ id, text }) => [id, text])).toEqual([
        [ids[1], 'two'],
        [ids[2], 'three'],
      ]);
      expect(part.decisions.map(({ saidBy }) => saidBy)).toEqual(['planner', 'planner']);
      expect((await queries.decisions('shop')).map(({ id, saidBy }) => [id, saidBy])).toEqual([
        [ids[0], 'person'],
        [ids[1], 'planner'],
        [ids[2], 'planner'],
      ]);
      expect(part.lastDecisionId).toBe(ids[2]);
      expect(view.lastDecisionId).toBe(ids[2]);
      expect(part.events).toEqual([{ kind: 'action', facts: { action: 'x' }, at: expect.any(String) }]);
      expect(none).toMatchObject({ decisions: [], lastDecisionId: null });
      expect(sources.filter((sql) => /backlog_decisions/.test(sql))).toEqual([]);
    }));

  it('records a decision of a person as the person, and one written in a planner turn as the planner', () =>
    withHarness(async (h) => {
      const shop = await h.seedBacklog('shop');
      const backlogs = h.db.app.get(BacklogRepository);
      await h.actions.recordDecision('ada', 'shop', { text: 'Use SQLite' });
      await backlogs.transaction((writers) =>
        h.actions.recordDecision('ada', 'shop', { text: 'Use Postgres' }, { turn: 'turn-1', writers, afterCommit: [] }),
      );

      expect((await backlogs.decisions(shop.id as number)).map(({ text, saidBy }) => [text, saidBy])).toEqual([
        ['Use SQLite', 'person'],
        ['Use Postgres', 'planner'],
      ]);
    }));
});

/** The shop of `seedShop` with a task of M2 that depends on the open `run` of M1, and a requirement that `merged` closed. */
async function seedCrossing(h: Harness): Promise<void> {
  await seedShop(h);
  const backlogs = h.db.app.get(BacklogRepository);
  const shop = (await backlogs.findBacklog('shop'))!;
  const [m1, m2] = await backlogs.milestones(shop.id as number);
  await h.seedTask(shop.id as number, 'cross', { milestoneId: m2.id as number, depends: ['run'] });
  await h.seedTask(shop.id as number, 'loose', {});
  await backlogs.saveRequirement({ milestoneId: m1.id as number, ref: 'M1.R1', text: 'It works', status: 'closed' });
  const merged = await h.task(shop.id as number, 'merged');
  await backlogs.saveTask({ ...merged, covers: ['M1.R1'] });
  const other = await h.task(shop.id as number, 'other');
  await backlogs.saveTask({ ...other, covers: ['M1.R1'] });
}

describe('BacklogQueries view by milestone word', () => {
  it("holds only that milestone's tasks, with the row fields and no files or events, and counts every task", () =>
    withHarness(async (h) => {
      await seedCrossing(h);
      const queries = backlogQueriesOn(h.db.app, h.db.clock);
      const slugs = async (shown?: Parameters<typeof queries.view>[1]) =>
        (await queries.view('shop', shown)).tasks.map((task) => task.slug);

      expect(await slugs(1)).toEqual(['merged', 'skipped', 'run', 'split', 'planned', 'last']);
      expect(await slugs(2)).toEqual(['other', 'cross']);
      expect(await slugs('items')).toEqual(['loose']);
      expect(await slugs('all')).toHaveLength(9);
      expect(await slugs(7)).toEqual([]);
      expect(await slugs()).toEqual([]);
      const view = await queries.view('shop', 2);
      expect(view).toMatchObject({ shown: 2, taskCount: 9 });
      expect(view).not.toHaveProperty('events');
      expect(view.tasks[0]).not.toHaveProperty('files');
      expect((await queries.view('shop')).shown).toBeNull();
    }));

  it('reads no time left for a milestone whose tasks it did not take', () =>
    withHarness(async (h) => {
      await seedCrossing(h);
      const queries = backlogQueriesOn(h.db.app, h.db.clock);

      const view = await queries.view('shop', 2);
      const all = await queries.view('shop', 'all');

      expect(view.milestones.find((item) => item.number === 1)?.etaMs).toBeNull();
      expect(all.milestones.find((item) => item.number === 1)?.etaMs).toBeGreaterThan(0);
    }));

  it('says what a row of M2 waits for: the slug of an open task of M1', () =>
    withHarness(async (h) => {
      await seedCrossing(h);
      const queries = backlogQueriesOn(h.db.app, h.db.clock);

      const rows = (await queries.view('shop', 2)).tasks;

      expect(rows.map((row) => [row.slug, row.waitsFor])).toEqual([
        ['other', null],
        ['cross', 'run'],
      ]);
      const m1 = (await queries.view('shop', 1)).tasks;
      expect(m1.find((row) => row.slug === 'planned')?.waitsFor).toBe('run');
      expect(m1.find((row) => row.slug === 'run')?.waitsFor).toBeNull();
    }));

  it('lists the merged covering tasks in task order, with their titles, for a closed requirement only', () =>
    withHarness(async (h) => {
      await seedCrossing(h);
      const queries = backlogQueriesOn(h.db.app, h.db.clock);

      const view = await queries.view('shop', 'items');

      expect(view.requirements.find((item) => item.ref === 'M1.R1')?.closedBy).toEqual([
        { slug: 'merged', title: 'merged', key: expect.stringMatching(/^merged-/) as string },
        { slug: 'other', title: 'other', key: expect.stringMatching(/^other-/) as string },
      ]);
    }));

  it("rebuilds the rows of a task's dependents when it changes, with waitsFor null once it merged", () =>
    withHarness(async (h) => {
      await seedCrossing(h);
      const queries = backlogQueriesOn(h.db.app, h.db.clock);
      const before = await queries.itemsPart(changeOf({ tasks: ['run'] }));
      await h.runs.change('run-1', (row) => writeRunState(row, { status: 'done', merge: { merged: {} } }));

      const part = await queries.itemsPart(changeOf({ tasks: ['run'] }));

      expect(before.tasks.changed.map((row) => [row.slug, row.waitsFor])).toEqual([
        ['run', null],
        ['planned', 'run'],
        ['cross', 'run'],
      ]);
      expect(part.tasks.changed.find((row) => row.slug === 'cross')?.waitsFor).toBeNull();
      expect(part.tasks.changed.find((row) => row.slug === 'planned')?.waitsFor).toBeNull();
    }));
});

describe('BacklogQueries task reads', () => {
  it("answers a task's files and its row, with what it waits for", () =>
    withHarness(async (h) => {
      await seedCrossing(h);
      const queries = backlogQueriesOn(h.db.app, h.db.clock);

      const detail = await queries.taskDetail('shop', 'cross');

      expect(detail).toMatchObject({ slug: 'cross', description: 'Do cross', files: ['cross.ts'] });
      expect(detail.task).toMatchObject({ slug: 'cross', milestone: 2, waitsFor: 'run' });
      expect(detail.task).toEqual((await queries.view('shop', 2)).tasks[1]);
    }));

  it('names every task in plan order across milestones', () =>
    withHarness(async (h) => {
      await seedCrossing(h);

      const names = await backlogQueriesOn(h.db.app, h.db.clock).taskNames('shop');

      expect(names.map((name) => [name.slug, name.milestone])).toEqual([
        ['merged', 1],
        ['skipped', 1],
        ['run', 1],
        ['split', 1],
        ['planned', 1],
        ['other', 2],
        ['last', 1],
        ['cross', 2],
        ['loose', null],
      ]);
      expect(names[0]).toEqual({ slug: 'merged', title: 'merged', milestone: 1, status: 'merged', runKey: null });
      await expect(backlogQueriesOn(h.db.app, h.db.clock).taskNames('none')).rejects.toThrow('no backlog none');
    }));

  it("gives the named tasks and a proposed milestone's tasks in plan order", () =>
    withHarness(async (h) => {
      await seedCrossing(h);
      const shop = (await h.db.app.get(BacklogRepository).findBacklog('shop'))!;

      const names = await backlogQueriesOn(h.db.app, h.db.clock).chatNames(shop.id as number, {
        slugs: ['loose', 'run'],
        milestones: [2],
      });

      expect(names.map((name) => name.slug)).toEqual(['run', 'other', 'cross', 'loose']);
    }));
});

describe('BacklogQueries summary', () => {
  it('is the entry of the list for that backlog', () =>
    withHarness(async (h) => {
      await seedShop(h);
      const queries = backlogQueriesOn(h.db.app, h.db.clock);
      const listed = await queries.list();

      expect(await queries.summary('shop')).toEqual(listed[0]);
      expect(await queries.summary('lab')).toEqual(listed[1]);
      expect(await queries.summary('none')).toBeNull();
    }));
});
