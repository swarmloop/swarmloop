import { DataSource } from 'typeorm';
import { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { BacklogChatRepository } from '../../history/backlog/chat.repository';
import { milestoneWork } from '../../contract/steps/milestone-work';
import { PhaseTimes } from '../../core/output/phase-times';
import { meterDatabase } from '../../api/database-meter.spec-helpers';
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

async function spend(harness: Harness, runKey: string, usd: number, chatId: string): Promise<void> {
  const calls = harness.db.app.get(AgentCallRepository);
  const id = await calls.open({
    kind: 'call',
    startedAt: harness.db.clock.iso(),
    resumed: false,
    runtime: 'claude',
    model: 'claude-opus-5-5',
    requestText: 'do it',
    runKey,
    step: 'implement',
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

describe('BacklogQueries view', () => {
  it('times its reads as phases when the caller keeps phase times', () =>
    withHarness(async (h) => {
      await h.seedBacklog('shop');
      const phases = new PhaseTimes(h.db.clock);

      await backlogQueriesOn(h.db.app, h.db.clock).view('shop', phases);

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
      await chat.saveTurn({ ...turn, turnKey: 'in-m1', milestoneId: milestone.id, usd: 0.5 });
      await chat.saveTurn({ ...turn, turnKey: 'in-none', milestoneId: null, usd: 4 });

      const view = await backlogQueriesOn(h.db.app, h.db.clock).view('shop');

      expect(view.tasks[0]).toMatchObject({ usd: 3, subtaskCounts: { running: 1 } });
      expect((await backlogQueriesOn(h.db.app, h.db.clock).subtaskLines('shop', 'pay'))[0]).toMatchObject({
        runKey: 'pay-1-a',
        usd: 2,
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
  await chat.saveTurn({ ...turn, turnKey: 'in-m1', milestoneId: m1.id, usd: 0.25, createdAt: h.db.clock.iso() });
  await chat.saveTurn({ ...turn, turnKey: 'in-none', milestoneId: null, usd: 9, createdAt: h.db.clock.iso() });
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
      const view = await queries.view('shop');
      const work = milestoneWork(view, 1);

      expect(shop).toEqual({
        name: 'shop',
        repositories: ['web', 'api'],
        paused: true,
        mergeMode: 'ok',
        milestones: [
          { number: 1, title: 'M1', status: 'active' },
          { number: 2, title: 'M2', status: 'proposed' },
        ],
        active: { number: 1, settled: work.settled, total: work.total, usd: 4.75, etaMs: view.milestones[0].etaMs },
        changedAt: changed,
        lastMessageAt: second!.createdAt,
      });
      expect(work).toMatchObject({ settled: 2, total: 6 });
      expect(shop.active?.usd).toBe(view.milestones[0].cost.usd);
      expect(shop.active?.etaMs).toBeGreaterThan(0);
      expect(lab).toMatchObject({ name: 'lab', repositories: ['web'], active: null, lastMessageAt: null });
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

  it('sums the money of the tasks and their subtasks in one statement over the run rows', () =>
    withHarness(async (h) => {
      await seedShop(h);
      const queries = backlogQueriesOn(h.db.app, h.db.clock);
      const phases = new PhaseTimes(h.db.clock);
      const meter = meterDatabase(h.db.app.get(DataSource));

      const { result, sources: sent } = await meter.measure(() => queries.list(phases));
      const [shop] = result;

      expect(shop.active?.usd).toBe(4.75);
      expect(sent.filter((sql) => /SUM\(.*FROM runs/s.test(sql))).toEqual([expect.stringContaining('spent_usd')]);
      expect(sent.filter((sql) => sql.includes('agent_exchanges'))).toEqual([]);
      expect(phases.line()).toMatch(/^backlogs \d+ ms, active tasks \d+ ms, money \d+ ms, time left \d+ ms$/);
    }));

  it('times its four reads as phases', () =>
    withHarness(async (h) => {
      const phases = new PhaseTimes(h.db.clock);

      await backlogQueriesOn(h.db.app, h.db.clock).list(phases);

      expect(phases.line()).toMatch(/^backlogs \d+ ms, active tasks \d+ ms, money \d+ ms, time left \d+ ms$/);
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
    decisions: 0,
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
      const view = await queries.view('shop');

      const part = await queries.itemsPart(changeOf({ tasks: ['run', 'split'], descriptions: ['run'] }));

      expect(part.tasks.changed).toEqual(view.tasks.filter((task) => ['run', 'split'].includes(task.slug)));
      expect(part.tasks.order).toEqual(view.tasks.map((task) => task.slug));
      expect(part.milestones.changed).toEqual([view.milestones[0]]);
      expect(part.milestones.order).toEqual(view.milestones.map((item) => String(item.number)));
      expect(part.descriptions).toEqual([
        { slug: 'run', revision: expect.any(Number), description: expect.any(String) },
      ]);
      expect(part).toMatchObject({
        tasks: { removed: [] },
        subtasks: {},
        decisions: [],
        events: [],
        decisionCount: 0,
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
      const view = await queries.view('shop');

      const part = await queries.itemsPart(changeOf({ own: true, mergeMode: true, requirements: true }));

      expect(part.own).toEqual({ repositories: view.repositories, mergeMode: view.mergeMode, paused: view.paused });
      expect(part.tasks.changed).toEqual(view.tasks);
      expect(part.requirements).toEqual(view.requirements);
    }));

  it('takes the milestones the change names with those of the rows, and no task row for a pause', () =>
    withHarness(async (h) => {
      await seedShop(h);
      const queries = backlogQueriesOn(h.db.app, h.db.clock);
      const view = await queries.view('shop');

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
      const view = await queries.view('shop');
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
      expect(none.tasks.changed).toEqual(view.tasks.filter((task) => task.slug === 'run'));
      expect(memory.known.get('run-1')).toEqual(['https://held.example/1']);
    }));

  it('reads the decisions and events added, and the count of all decisions', () =>
    withHarness(async (h) => {
      const shop = await h.seedBacklog('shop');
      const backlogs = h.db.app.get(BacklogRepository);
      for (const text of ['one', 'two', 'three']) {
        await backlogs.addDecision({ backlogId: shop.id as number, text, who: 'owner', createdAt: h.db.clock.iso() });
      }
      await backlogs.recordEvent(shop.id as number, 'a', 'action', { action: 'x' });
      const queries = backlogQueriesOn(h.db.app, h.db.clock);
      const view = await queries.view('shop');

      const part = await queries.itemsPart(changeOf({ decisions: 2, events: 1 }));

      expect(part.decisions.map((decision) => decision.text)).toEqual(['two', 'three']);
      expect(part.decisionCount).toBe(view.decisionCount);
      expect(part.events).toEqual(view.events.slice(0, 1));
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
