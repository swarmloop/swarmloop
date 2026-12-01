import type { DocumentEntity, RunEntity } from '../../../history/entities';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { repositoryDatabase } from '../../../history/repository.spec-helpers';
import type { BacklogEventKind } from '../../../contract/backlog/backlog';
import { REASON } from '../../../contract/states/run-state';
import { briefOf } from './brief';

const planned = {
  prompt: 'Build the page.',
  taskId: 'f95',
  taskRevision: 2,
  state: 'waiting',
  stateReason: JSON.stringify({ code: REASON.notStarted, message: 'the owner starts it', on: 'backlog' }),
} as unknown as RunEntity;

const started = { ...planned, state: 'working', stateReason: null } as RunEntity;

const instruction = (body: string, by: string, at: string): DocumentEntity =>
  ({ kind: 'instructions:plan', body, author: by, createdAt: at }) as DocumentEntity;

/** One event of the backlog: a change of a task's description, or any other event when `before` is left out. */
interface Recorded {
  task: string;
  via?: string;
  before?: string;
  after?: string;
  kind?: BacklogEventKind;
}

describe('briefOf', () => {
  let db: Awaited<ReturnType<typeof repositoryDatabase>>;
  let names = 0;

  beforeAll(async () => {
    db = await repositoryDatabase();
  });

  afterAll(async () => {
    await db.close();
  });

  /** Records the events of a new backlog one second apart, in order, and reads the newest change of 'f95' as the Brief does. */
  async function recorded(events: Recorded[]) {
    const backlogs = db.app.get(BacklogRepository);
    const backlog = await backlogs.saveBacklog({
      name: `shop-${(names += 1)}`,
      owner: 'ada',
      repositories: ['web'],
      mergeMode: 'ok',
      paused: true,
      createdAt: db.clock.iso(),
    });
    const at: string[] = [];
    for (const [index, event] of events.entries()) {
      db.clock.advance(1000);
      at.push(db.clock.iso());
      const { task, via = 'the planner', before, after, kind = 'action' } = event;
      const facts = { action: 'change task', task, via, ...(before === undefined ? {} : { before }) };
      await backlogs.recordEvent(
        backlog.id as number,
        `e${index}`,
        kind,
        after === undefined ? facts : { ...facts, after },
      );
    }
    return { change: await backlogs.lastDescriptionChange(backlog.id as number, 'f95'), at };
  }

  it('is the description of a planned task, with its task and the planner last change', async () => {
    const { change, at } = await recorded([
      { task: 'f95', before: 'Older before.' },
      { task: 'f95', before: 'Newer before.', after: 'Planner text.' },
    ]);
    expect(briefOf({ run: planned, documents: [], backlog: 'shop', change })).toEqual({
      text: 'Build the page.',
      planned: true,
      instructions: [],
      task: { backlog: 'shop', slug: 'f95', revision: 2 },
      plannerChange: { before: 'Newer before.', after: 'Planner text.', at: at[1] },
    });
  });

  it("has no planner change once a person changed the description after it: the diff and Undo would cover the person's text", async () => {
    const { change } = await recorded([
      { task: 'f95', before: 'Before.' },
      { task: 'f95', before: 'By the planner.', via: 'a person' },
    ]);
    expect(briefOf({ run: planned, documents: [], backlog: 'shop', change }).plannerChange).toBeNull();
  });

  it("keeps the planner's change over a person's older change of the description", async () => {
    const { change } = await recorded([
      { task: 'f95', before: 'Before.', via: 'a person' },
      { task: 'f95', before: 'By the planner.' },
    ]);
    expect(briefOf({ run: planned, documents: [], backlog: 'shop', change }).plannerChange?.before).toBe(
      'By the planner.',
    );
  });

  it('ignores the change of another task and a change that kept the description', async () => {
    const { change } = await recorded([
      { task: 'f95', before: undefined },
      { task: 'f96', before: 'x' },
    ]);
    expect(briefOf({ run: planned, documents: [], backlog: 'shop', change }).plannerChange).toBeNull();
  });

  it("shows the planner's change however many events came after it, until a person changes the description", async () => {
    const later: Recorded[] = Array.from({ length: 201 }, (_, index) => {
      if (index % 3 === 0) return { task: 'f96', before: 'x' };
      if (index % 3 === 1) return { task: 'f95', before: undefined };
      return { task: 'f95', before: 'Merged.', kind: 'task-merged' };
    });
    const planner: Recorded = { task: 'f95', before: 'Before.', after: 'Planner text.' };

    const old = await recorded([planner, ...later]);
    expect(briefOf({ run: planned, documents: [], backlog: 'shop', change: old.change }).plannerChange).toEqual({
      before: 'Before.',
      after: 'Planner text.',
      at: old.at[0],
    });

    const changed = await recorded([planner, ...later, { task: 'f95', before: 'Planner text.', via: 'a person' }]);
    expect(briefOf({ run: planned, documents: [], backlog: 'shop', change: changed.change }).plannerChange).toBeNull();
  });

  it('is the prompt a started run began with, and lists the later instructions with time and author', () => {
    const run = { ...started, prompt: 'Build the page.\n\nUse tabs.\n\nNo emoji.' } as RunEntity;
    const documents = [
      instruction('Use tabs.', 'person', 't1'),
      { kind: 'requirements', body: 'x', author: null } as DocumentEntity,
      instruction('No emoji.', 'planner', 't2'),
    ];
    const brief = briefOf({ run, documents, backlog: 'shop', change: null });
    expect(brief.text).toBe('Build the page.');
    expect(brief.planned).toBe(false);
    expect(brief.instructions).toEqual([
      { text: 'Use tabs.', at: 't1', by: 'person' },
      { text: 'No emoji.', at: 't2', by: 'planner' },
    ]);
    expect(brief.plannerChange).toBeNull();
  });

  it('has no task for a run that is no backlog task', () => {
    const run = { ...started, taskId: null } as RunEntity;
    expect(briefOf({ run, documents: [], backlog: undefined, change: null }).task).toBeNull();
  });
});
