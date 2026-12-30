import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { AddressInfo } from 'net';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { PhaseTimes, SLOW_MS } from '../../core/output/phase-times';
import type { BacklogActions } from '../../pipeline/backlog/actions/actions';
import type { BacklogRepository } from '../../history/backlog/backlog.repository';
import { BacklogQueries } from '../../pipeline/backlog/queries';
import type { TaskFigures } from '../../pipeline/backlog/task-figures';
import type { FigureReads } from '../../history/kept-figures/figure-reads';
import type { BacklogSummaries } from '../../pipeline/backlog/summaries';
import { timed } from '../../core/output/phase-times';
import { Clock } from '../../core/clock';
import { BacklogActions as ActionsToken } from '../../pipeline/backlog/actions/actions';
import type { BacklogItemsPart } from '../../contract/backlog/chat';
import { BacklogsController } from './backlogs.controller';

const VIEW = { name: 'shop' };
/** What a task write changed of the page: one row, its milestone and the action's event, no other task. */
const PART = {
  tasks: { changed: [{ slug: 'one', title: 'One' }], removed: [], order: ['one'] },
  milestones: { changed: [{ number: 1 }], removed: [], order: ['1'] },
  subtasks: {},
  decisions: [],
  lastDecisionId: null,
  endedDecisions: [],
  events: [{ kind: 'action', facts: { action: 'change task', task: 'one' } }],
  descriptions: [],
  briefs: {},
} as unknown as BacklogItemsPart;
const SUMMARY = { name: 'shop', repositories: [], mergeMode: 'green', paused: false, milestones: [] };

function controller() {
  const answer = jest.fn().mockResolvedValue(PART);
  const view = jest.fn().mockResolvedValue(VIEW);
  const actions = {
    createBacklog: answer,
    runBacklog: answer,
    pause: answer,
    unpause: answer,
    addRepository: answer,
    setRepositoryAccess: answer,
    recordDecision: answer,
    proposeMilestone: answer,
    runMilestone: answer,
    moveMilestone: answer,
    acceptMilestone: answer,
    deleteMilestone: answer,
    addRequirements: answer,
    closeRequirement: answer,
    addTasks: answer,
    changeTask: answer,
    deleteTask: answer,
    skipTask: answer,
    mergeTask: answer,
    runTaskNow: answer,
    addItem: answer,
    moveItem: answer,
    dropItem: answer,
  };
  const queries = {
    list: jest.fn().mockResolvedValue([SUMMARY]),
    view,
    taskDetail: async (name: string, slug: string) => ({
      slug,
      revision: 1,
      description: `${name} ${slug}`,
      files: [`${slug}.ts`],
    }),
    taskNames: async () => [{ slug: 'one', title: 'One', milestone: 1, status: 'waiting', runKey: null }],
    decisions: async () => [{ id: 5, text: 'Use SQLite', who: 'bob', saidBy: 'person', at: 'then' }],
    subtaskLines: async (_name: string, slug: string) => [{ runKey: `${slug}-a` }],
  };
  return {
    answer,
    queries,
    controller: new BacklogsController(
      actions as unknown as BacklogActions,
      queries as unknown as BacklogQueries,
      new FakeClock(),
    ),
  };
}

describe('BacklogsController', () => {
  it('hands the actor and the body of each write route to the service and returns its answer', async () => {
    const { controller: routes, answer } = controller();
    const body = { text: 'x' } as never;
    const calls: [() => Promise<unknown>, unknown[]][] = [
      [() => routes.create('ada', body), ['ada', body]],
      [() => routes.run('ada', 'shop'), ['ada', 'shop']],
      [() => routes.pause('ada', 'shop'), ['ada', 'shop']],
      [() => routes.unpause('ada', 'shop'), ['ada', 'shop']],
      [() => routes.addRepository('ada', 'shop', body), ['ada', 'shop', body]],
      [() => routes.setRepositoryAccess('ada', 'shop', body), ['ada', 'shop', body]],
      [() => routes.recordDecision('ada', 'shop', body), ['ada', 'shop', body]],
      [() => routes.proposeMilestone('ada', 'shop', body), ['ada', 'shop', body]],
      [() => routes.moveMilestone('ada', 'shop', 2, body), ['ada', 'shop', 2, body]],
      [() => routes.runMilestone('ada', 'shop', 2), ['ada', 'shop', 2]],
      [() => routes.acceptMilestone('ada', 'shop', 2), ['ada', 'shop', 2]],
      [() => routes.deleteMilestone('ada', 'shop', 2), ['ada', 'shop', 2]],
      [() => routes.addRequirements('ada', 'shop', 2, body), ['ada', 'shop', 2, body]],
      [() => routes.closeRequirement('ada', 'shop', 'M1.R1', body), ['ada', 'shop', 'M1.R1', body]],
      [() => routes.addTasks('ada', 'shop', body), ['ada', 'shop', body]],
      [() => routes.changeTask('ada', 'shop', 'one', body), ['ada', 'shop', 'one', body]],
      [() => routes.deleteTask('ada', 'shop', 'one'), ['ada', 'shop', 'one']],
      [() => routes.skipTask('ada', 'shop', 'one'), ['ada', 'shop', 'one']],
      [() => routes.mergeTask('ada', 'shop', 'one'), ['ada', 'shop', 'one']],
      [() => routes.runTaskNow('ada', 'shop', 'one'), ['ada', 'shop', 'one']],
      [() => routes.addItem('ada', 'shop', body), ['ada', 'shop', body]],
      [() => routes.moveItem('ada', 'shop', 'one', body), ['ada', 'shop', 'one', body]],
      [() => routes.dropItem('ada', 'shop', 'one'), ['ada', 'shop', 'one']],
    ];
    for (const [call, args] of calls) {
      answer.mockClear();
      expect(await call()).toBe(PART);
      expect(answer).toHaveBeenCalledWith(...args);
    }
  });

  it('a task write answers with a BacklogItemsPart of what it changed', async () => {
    const { controller: routes } = controller();
    const part: BacklogItemsPart = await routes.changeTask('ada', 'shop', 'one', { title: 'One' });
    expect(part.tasks.changed.map((task) => task.slug)).toEqual(['one']);
    expect(part.events).toHaveLength(1);
    expect(part).not.toHaveProperty('name');
  });

  it('answers the reads from the queries', async () => {
    const { controller: routes, queries } = controller();
    expect(await routes.list()).toEqual([SUMMARY]);
    expect(await routes.view('shop', 'all')).toBe(VIEW);
    expect(queries.view).toHaveBeenCalledWith('shop', 'all', expect.any(PhaseTimes));
    expect(await routes.view('shop')).toBe(VIEW);
    expect(queries.view).toHaveBeenLastCalledWith('shop', undefined, expect.any(PhaseTimes));
  });

  it('answers what opens on the page: a task detail, the decisions and the subtask lines of a task', async () => {
    const { controller: routes } = controller();
    expect(await routes.taskDetail('shop', 'one')).toEqual({
      slug: 'one',
      revision: 1,
      description: 'shop one',
      files: ['one.ts'],
    });
    expect(await routes.taskNames('shop')).toEqual([
      { slug: 'one', title: 'One', milestone: 1, status: 'waiting', runKey: null },
    ]);
    expect(await routes.decisions('shop')).toEqual([
      { id: 5, text: 'Use SQLite', who: 'bob', saidBy: 'person', at: 'then' },
    ]);
    expect(await routes.subtaskLines('shop', 'one')).toEqual([{ runKey: 'one-a' }]);
  });

  describe('slow line', () => {
    /** A clock that moves `step` ms each time it is read, so every timed phase takes that long. */
    class TickingClock extends FakeClock {
      constructor(private readonly step: number) {
        super();
      }

      override now(): number {
        this.advance(this.step);
        return super.now();
      }
    }

    /** A list that times one phase, as the real one times its own. */
    const queries = {
      list: (phases: PhaseTimes) => timed(phases, 'rows', () => Promise.resolve([])),
      view: (_name: string, _shown: unknown, phases: PhaseTimes) => timed(phases, 'tasks', () => Promise.resolve({})),
    } as unknown as BacklogQueries;
    const controllerOn = (clock: FakeClock) => new BacklogsController({} as unknown as BacklogActions, queries, clock);
    const listWith = (clock: FakeClock) => controllerOn(clock).list();

    it('writes one warn line with the time of each phase when the list takes over the slow limit', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      try {
        await listWith(new TickingClock(SLOW_MS));
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toMatch(/^GET \/backlogs took \d+ ms: rows \d+ ms$/);
      } finally {
        warn.mockRestore();
      }
    });

    it('writes one warn line with the time of each phase when one backlog takes over the slow limit', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      try {
        await controllerOn(new TickingClock(SLOW_MS)).view('shop');
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toMatch(/^GET \/backlogs\/shop took \d+ ms: tasks \d+ ms$/);
      } finally {
        warn.mockRestore();
      }
    });

    it('writes no line when the list is quick', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      try {
        await listWith(new FakeClock());
        expect(warn).not.toHaveBeenCalled();
      } finally {
        warn.mockRestore();
      }
    });
  });
});

type Row = Record<string, unknown>;

function queriesOver(
  mergeMode: 'green' | 'ok',
  requirements: Row[],
  tasks: Row[],
  runRows: Record<string, Row> = {},
  milestones: Row[] = [{ id: 10, number: 3, title: 'T', goal: 'G', status: 'active', queuedAfterId: null }],
): BacklogQueries {
  const backlog = { id: 1, name: 'shop', owner: 'ada', repositories: ['r'], mergeMode, paused: false };
  const repository = {
    listBacklogs: async () => [backlog],
    findBacklog: async () => backlog,
    milestones: async () => milestones,
    requirements: async () => requirements,
    taskRuns: async () => ({ tasks, runs: new Map(Object.entries(runRows)) }),
    taskRun: async (_id: number, slug: string) => {
      const task = tasks.find((candidate) => candidate.slug === slug);
      return task ? { task, run: { id: 5 } } : null;
    },
    taskSlugs: async () => tasks.map((candidate) => candidate.slug),
    tasks: async () => tasks,
    decisions: async () => [{ id: 5, text: 'Use SQLite', who: 'bob', saidBy: 'person', createdAt: 'then' }],
    lastDecisionId: async () => 5,
    events: async () => [],
  };
  const kept = { totals: async () => [] };
  const figures = {
    of: async () => ({ byRun: new Map(), milestoneEta: () => null }),
    linesOf: async () => [{ title: 'Part', state: 'working', step: 'checks', runKey: 'run-1-a', usd: 1, elapsedMs: 5 }],
  };
  return new BacklogQueries(
    repository as unknown as BacklogRepository,
    kept as unknown as FigureReads,
    figures as unknown as TaskFigures,
    {} as unknown as BacklogSummaries,
  );
}

const requirement = (ref: string, status: string): Row => ({ ref, milestoneId: 10, text: ref, status });
const task = (slug: string, overrides: Row = {}): Row => ({
  slug,
  key: `run-${slug}`,
  title: slug,
  description: `about ${slug}`,
  milestoneId: 10,
  status: 'green',
  note: '',
  runKey: 'run-1',
  repositories: ['r'],
  merged: {},
  covers: [],
  attachments: [],
  depends: [],
  manual: false,
  mergeOk: false,
  ...overrides,
});

describe('BacklogQueries view', () => {
  it('gives a queued milestone the number of the one it waits behind and an active one null', async () => {
    const milestones = [
      { id: 10, number: 3, title: 'T', goal: 'G', status: 'active', queuedAfterId: null },
      { id: 11, number: 4, title: 'U', goal: 'H', status: 'queued', queuedAfterId: 10 },
    ];
    const view = await queriesOver('green', [], [], {}, milestones).view('shop', 'all');
    expect(view.milestones.map((item) => item.queuedAfter)).toEqual([null, 3]);
  });

  it('carries the covers and depends of each task, and no description, decision or subtask line', async () => {
    const queries = queriesOver('green', [], [task('a', { covers: ['M3.R1'], depends: ['b'] })]);
    const view = await queries.view('shop', 'all');
    expect(view.tasks[0]).toMatchObject({ covers: ['M3.R1'], depends: ['b'], subtaskCounts: {} });
    expect(view.tasks[0]).not.toHaveProperty('description');
    expect(view.tasks[0]).not.toHaveProperty('subtasks');
    expect(view).not.toHaveProperty('decisions');
    expect(view.lastDecisionId).toBe(5);
  });

  it('answers the detail of a task, the decisions and the subtask lines of a task with a run', async () => {
    const queries = queriesOver('green', [], [task('a', { revision: 2 }), task('b', { runKey: null })]);
    expect(await queries.taskDetail('shop', 'a')).toMatchObject({
      slug: 'a',
      revision: 2,
      description: 'about a',
      task: { slug: 'a', milestone: 3, waitsFor: null },
    });
    expect(await queries.decisions('shop')).toEqual([
      { id: 5, text: 'Use SQLite', who: 'bob', saidBy: 'person', at: 'then' },
    ]);
    expect(await queries.subtaskLines('shop', 'a')).toMatchObject([{ runKey: 'run-1-a' }]);
    expect(await queries.subtaskLines('shop', 'b')).toEqual([]);
    await expect(queries.taskDetail('shop', 'missing')).rejects.toThrow('no task missing');
  });

  it("shows a task's run from its stored row, and null for a run the server does not know or no run", async () => {
    const waiting = {
      state: 'waiting',
      stateReason: JSON.stringify({ code: 'NEEDS_ANSWERS', message: 'Open questions' }),
    };
    const queries = queriesOver(
      'green',
      [],
      [task('asks', { runKey: 'run-1' }), task('lost', { runKey: 'run-gone' }), task('none', { runKey: null })],
      { 'run-1': waiting },
    );
    const runs = Object.fromEntries((await queries.view('shop', 'all')).tasks.map((item) => [item.slug, item.run]));
    expect(runs.asks).toMatchObject({ state: 'waiting', stateReason: { code: 'NEEDS_ANSWERS' } });
    expect(runs.lost).toBeNull();
    expect(runs.none).toBeNull();
  });

  it('says a task waits for OK only when it started, is green, has no OK and the mode or the task asks for it', async () => {
    const tasks = [
      task('plain'),
      task('manual', { manual: true }),
      task('okd', { mergeOk: true }),
      task('no-run', { runKey: null }),
      task('red', { status: 'red' }),
    ];
    const waits = async (mode: 'green' | 'ok') =>
      Object.fromEntries(
        (await queriesOver(mode, [], tasks).view('shop', 'all')).tasks.map((item) => [item.slug, item.waitsForOk]),
      );
    expect(await waits('ok')).toEqual({ plain: true, manual: true, okd: false, 'no-run': false, red: false });
    expect(await waits('green')).toEqual({ plain: false, manual: true, okd: false, 'no-run': false, red: false });
  });

  it('lists the merged covering tasks in task order, with their titles, for a closed requirement only', async () => {
    const tasks = [
      task('first', { status: 'merged', covers: ['M3.R1', 'M3.R3'] }),
      task('running', { status: 'running', covers: ['M3.R1'] }),
      task('second', { status: 'merged', covers: ['M3.R1'] }),
    ];
    const requirements = [requirement('M3.R1', 'closed'), requirement('M3.R2', 'closed'), requirement('M3.R3', 'open')];
    const view = await queriesOver('green', requirements, tasks).view('shop');
    expect(view.requirements.map((item) => item.closedBy.map((closing) => closing.slug))).toEqual([
      ['first', 'second'],
      [],
      [],
    ]);
    expect(view.requirements[0].closedBy[0]).toEqual({ slug: 'first', title: 'first', key: 'run-first' });
  });
});

describe('BacklogsController input door', () => {
  const addTasks = jest.fn().mockResolvedValue(VIEW);
  const changeTask = jest.fn().mockResolvedValue(VIEW);
  const moveMilestone = jest.fn().mockResolvedValue(VIEW);
  const deleteMilestone = jest.fn().mockResolvedValue(VIEW);
  let app: Awaited<ReturnType<typeof boot>>;

  async function boot() {
    const module = await Test.createTestingModule({
      controllers: [BacklogsController],
      providers: [
        { provide: ActionsToken, useValue: { addTasks, changeTask, moveMilestone, deleteMilestone } },
        { provide: BacklogQueries, useValue: {} },
        { provide: Clock, useValue: new FakeClock() },
      ],
    }).compile();
    const nest = module.createNestApplication({ logger: false });
    await nest.listen(0, '127.0.0.1');
    return nest;
  }

  async function send(method: string, path: string, body: unknown): Promise<{ status: number; message: string }> {
    const port = (app.getHttpServer().address() as AddressInfo).port;
    const answer = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = (await answer.json()) as { message: string };
    return { status: answer.status, message: json.message };
  }

  const task = { id: 'a', title: 'A', description: 'd' };

  beforeAll(async () => {
    app = await boot();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => jest.clearAllMocks());

  it('refuses a string where an array is due, naming the field, and does not call the action', async () => {
    const answer = await send('POST', '/backlogs/shop/tasks', [{ ...task, proof: '' }]);
    expect(answer.status).toBe(400);
    expect(answer.message).toContain('proof');
    expect(addTasks).not.toHaveBeenCalled();
  });

  it('refuses a missing title and an unknown field', async () => {
    const missing = await send('POST', '/backlogs/shop/tasks', [{ id: 'a', description: 'd' }]);
    expect(missing.status).toBe(400);
    expect(missing.message).toContain('title');
    const unknown = await send('PATCH', '/backlogs/shop/tasks/a', { colour: 'red' });
    expect(unknown.status).toBe(400);
    expect(unknown.message).toContain('colour');
    expect(addTasks).not.toHaveBeenCalled();
    expect(changeTask).not.toHaveBeenCalled();
  });

  it('refuses a milestone number that is not a count', async () => {
    const answer = await send('PATCH', '/backlogs/shop/milestones/abc', { after: null });
    expect(answer.status).toBe(400);
    expect(moveMilestone).not.toHaveBeenCalled();
  });

  it('refuses a milestone number that is not a count for a delete, and does not call the action', async () => {
    const answer = await send('DELETE', '/backlogs/shop/milestones/abc', undefined);
    expect(answer.status).toBe(400);
    expect(deleteMilestone).not.toHaveBeenCalled();
  });

  it('hands a valid request to the action with the number converted', async () => {
    const answer = await send('PATCH', '/backlogs/shop/milestones/2', { after: 1 });
    expect(answer.status).toBe(200);
    expect(moveMilestone).toHaveBeenCalledWith(null, 'shop', 2, { after: 1 });
  });
});
